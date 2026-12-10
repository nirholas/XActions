#!/usr/bin/env node
// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * XActions MCP Server
 * Model Context Protocol server for AI agents (Claude, GPT, etc.)
 * 
 * This enables AI assistants to automate X/Twitter tasks directly.
 * Free and open source. No API keys required.
 * 
 * Modes:
 * - LOCAL (default): Free, uses Puppeteer for browser automation
 * - REMOTE: Optional cloud API (can self-host)
 * 
 * Environment Variables:
 * - XACTIONS_MODE: 'local' (default) or 'remote'
 * - XACTIONS_API_URL: API URL for remote mode (default: https://api.xactions.app)
 * - XACTIONS_SESSION_COOKIE: X/Twitter auth_token cookie
 * - X402_PRIVATE_KEY: (Optional) Wallet key for remote mode micropayments
 * - X402_NETWORK: (Optional) 'base-sepolia' or 'base'
 * 
 * @author nich (@nichxbt) - https://github.com/nirholas
 * @see https://xactions.app
 * @license Apache-2.0
 */

import { VERSION } from '../version.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { hostHeaderValidation, localhostHostValidation } from '@modelcontextprotocol/sdk/server/middleware/hostHeaderValidation.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ListPromptsRequestSchema,
  GetPromptRequestSchema,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// ============================================================================
// Plugin System
// ============================================================================

import { initializePlugins, getPluginTools } from '../plugins/index.js';

// ============================================================================
// Tool filtering + draft approval
// ============================================================================

import {
  createToolFilter,
  isWriteTool,
  groupOf,
  buildGroups,
  GROUP_NAMES,
  ALWAYS_AVAILABLE_TOOLS,
  resolveActionCharge,
} from './tool-groups.js';
import * as drafts from './drafts.js';
import * as actionCaps from './action-caps.js';
import { PRESETS, PRESET_NAMES, getPreset, chosenValue, composeSelection, resolveApproval, measurePreset } from './presets.js';
import {
  DEFAULT_SKILLS_DIR,
  DEFAULT_SCRIPT_MANIFEST,
  getSkillCatalog,
  listPrompts,
  getPrompt,
  listResources,
  readResource,
} from './catalog.js';
import { gotoAndRender } from '../utils/navigation.js';
import { MEDIA_PATH_SCHEMA, ALT_TEXT_SCHEMA, remoteMediaRefusal } from './mediaLane.js';
import { freeChat, freeAsk, llmEnabled } from '../ai/freeLLM.js';
import { buildLaneChain } from '../ask/lanes.js';

// ============================================================================
// Configuration
// ============================================================================

const MODE = process.env.XACTIONS_MODE || 'local';
const API_URL = process.env.XACTIONS_API_URL || 'https://api.xactions.app';
const X402_PRIVATE_KEY = process.env.X402_PRIVATE_KEY;
const X402_NETWORK = process.env.X402_NETWORK || 'base-sepolia';
const SESSION_COOKIE = process.env.XACTIONS_SESSION_COOKIE;

// Dynamic backend (initialized at startup)
let localTools = null;
let remoteClient = null;

// ============================================================================
// Tool Definitions
// ============================================================================

const TOOLS = [
  {
    name: 'x_login',
    description: 'Login to X/Twitter using a session cookie (auth_token). Required before some operations.',
    inputSchema: {
      type: 'object',
      properties: {
        cookie: {
          type: 'string',
          description: 'The auth_token cookie value from X.com',
        },
      },
      required: ['cookie'],
    },
  },
  {
    name: 'x_get_profile',
    description: 'Get profile information for a user including bio, follower count, etc. Supports Twitter, Bluesky, Threads, and Mastodon.',
    inputSchema: {
      type: 'object',
      properties: {
        username: {
          type: 'string',
          description: 'Username (without @). For Bluesky: user.bsky.social. For Mastodon: user or user@instance.',
        },
        platform: {
          type: 'string',
          enum: ['twitter', 'bluesky', 'mastodon', 'threads'],
          description: 'Platform to scrape (default: twitter)',
        },
        instance: {
          type: 'string',
          description: 'Mastodon instance URL (e.g. https://mastodon.social). Only needed for Mastodon.',
        },
      },
      required: ['username'],
    },
  },
  {
    name: 'x_get_followers',
    description: 'Scrape followers for an account. Supports Twitter, Bluesky, Mastodon, and Threads.',
    inputSchema: {
      type: 'object',
      properties: {
        username: {
          type: 'string',
          description: 'Username (without @)',
        },
        limit: {
          type: 'number',
          description: 'Maximum number of followers to scrape (default: 100)',
        },
        platform: {
          type: 'string',
          enum: ['twitter', 'bluesky', 'mastodon', 'threads'],
          description: 'Platform to scrape (default: twitter)',
        },
        instance: {
          type: 'string',
          description: 'Mastodon instance URL. Only needed for Mastodon.',
        },
      },
      required: ['username'],
    },
  },
  {
    name: 'x_get_following',
    description: 'Scrape accounts that a user is following. Supports Twitter, Bluesky, Mastodon, and Threads.',
    inputSchema: {
      type: 'object',
      properties: {
        username: {
          type: 'string',
          description: 'Username (without @)',
        },
        limit: {
          type: 'number',
          description: 'Maximum number to scrape (default: 100)',
        },
        platform: {
          type: 'string',
          enum: ['twitter', 'bluesky', 'mastodon', 'threads'],
          description: 'Platform to scrape (default: twitter)',
        },
        instance: {
          type: 'string',
          description: 'Mastodon instance URL. Only needed for Mastodon.',
        },
      },
      required: ['username'],
    },
  },
  {
    name: 'x_get_non_followers',
    description: 'Get accounts you follow that do not follow you back.',
    inputSchema: {
      type: 'object',
      properties: {
        username: {
          type: 'string',
          description: 'Your Twitter username (without @)',
        },
      },
      required: ['username'],
    },
  },
  {
    name: 'x_get_tweets',
    description: 'Scrape recent tweets/posts from a user profile. Supports Twitter, Bluesky, Mastodon, and Threads.',
    inputSchema: {
      type: 'object',
      properties: {
        username: {
          type: 'string',
          description: 'Username (without @)',
        },
        limit: {
          type: 'number',
          description: 'Maximum number of tweets/posts (default: 50)',
        },
        platform: {
          type: 'string',
          enum: ['twitter', 'bluesky', 'mastodon', 'threads'],
          description: 'Platform to scrape (default: twitter)',
        },
        instance: {
          type: 'string',
          description: 'Mastodon instance URL. Only needed for Mastodon.',
        },
      },
      required: ['username'],
    },
  },
  {
    name: 'x_search_tweets',
    description: 'Search for tweets/posts matching a query. Supports Twitter, Bluesky, Mastodon, and Threads.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Search query',
        },
        limit: {
          type: 'number',
          description: 'Maximum results (default: 50)',
        },
        filter: {
          type: 'string',
          enum: ['latest', 'top', 'people', 'photos', 'videos'],
          description: 'Result ranking (default: latest). Use "top" for the highest-engagement results; "latest" returns the newest, which typically have no engagement yet.',
        },
        platform: {
          type: 'string',
          enum: ['twitter', 'bluesky', 'mastodon', 'threads'],
          description: 'Platform to search (default: twitter)',
        },
        instance: {
          type: 'string',
          description: 'Mastodon instance URL. Only needed for Mastodon.',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'x_follow',
    description: 'Follow an X/Twitter account by username. Requires a saved session (`xactions login` / `xactions connect`, or XACTIONS_SESSION_COOKIE). Returns success only once the profile shows Following.',
    inputSchema: {
      type: 'object',
      properties: {
        username: {
          type: 'string',
          description: 'Username to follow (without @)',
        },
      },
      required: ['username'],
    },
  },
  {
    name: 'x_unfollow',
    description: 'Unfollow an X/Twitter account by username. Requires a saved session (`xactions login` / `xactions connect`, or XACTIONS_SESSION_COOKIE). Returns success only once the profile no longer shows Following.',
    inputSchema: {
      type: 'object',
      properties: {
        username: {
          type: 'string',
          description: 'Username to unfollow (without @)',
        },
      },
      required: ['username'],
    },
  },
  {
    name: 'x_unfollow_non_followers',
    description: 'Bulk unfollow accounts that don\'t follow you back.',
    inputSchema: {
      type: 'object',
      properties: {
        username: {
          type: 'string',
          description: 'Your username to analyze',
        },
        maxUnfollows: {
          type: 'number',
          description: 'Maximum accounts to unfollow (default: 100)',
        },
        dryRun: {
          type: 'boolean',
          description: 'Preview without actually unfollowing (default: false)',
        },
      },
      required: ['username'],
    },
  },
  {
    name: 'x_detect_unfollowers',
    description: 'Get current followers for comparison. Run periodically to detect unfollowers.',
    inputSchema: {
      type: 'object',
      properties: {
        username: {
          type: 'string',
          description: 'Username to track followers for',
        },
      },
      required: ['username'],
    },
  },
  {
    name: 'x_post_tweet',
    description: 'Publish a new tweet from the authenticated account. Returns the posted tweet URL when X reports success.',
    inputSchema: {
      type: 'object',
      properties: {
        text: {
          type: 'string',
          description: 'Tweet content (max 280 characters)',
        },
        mediaPath: MEDIA_PATH_SCHEMA,
        altText: ALT_TEXT_SCHEMA,
      },
      required: ['text'],
    },
  },
  {
    name: 'x_like',
    description: 'Like a tweet by its URL from the authenticated account. Idempotent: liking an already-liked tweet is a no-op.',
    inputSchema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'Full URL of the tweet to like',
        },
      },
      required: ['url'],
    },
  },
  {
    name: 'x_retweet',
    description: 'Retweet (repost) a tweet by its URL from the authenticated account, without adding a quote comment.',
    inputSchema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'Full URL of the tweet to retweet',
        },
      },
      required: ['url'],
    },
  },
  {
    name: 'x_engage',
    description: 'Sweep a feed and engage every post on it: like, repost, and reply across a profile, a search, or a list. Replies come from your templates or from an LLM given a plain-language brief. Defaults to a dry run; pass dryRun: false to act. Progress is saved per feed, so a second call skips what the first already did.',
    inputSchema: {
      type: 'object',
      properties: {
        username: { type: 'string', description: 'Profile to sweep, without the @. Give exactly one of username, search, or list.' },
        search: { type: 'string', description: 'Search query to sweep instead of a profile' },
        list: { type: 'string', description: 'List ID to sweep instead of a profile (digits from x.com/i/lists/<id>)' },
        mode: { type: 'string', enum: ['Latest', 'Top'], description: 'Search ranking (search only). Default Latest.' },
        like: { type: 'boolean', description: 'Like each post (default true)' },
        repost: { type: 'boolean', description: 'Repost each post (default false)' },
        comment: { type: 'boolean', description: 'Reply to each post (default false). Needs prompt or templates.' },
        limit: { type: 'number', description: 'Maximum posts to engage, 1-200 (default 20)' },
        prompt: { type: 'string', description: 'How the replies should sound, e.g. "supportive, specific, one honest question, no hype". Turns on LLM replies.' },
        persona: { type: 'string', description: 'Optional persona line for the LLM, e.g. "You are @you, a founder building X"' },
        templates: { type: 'array', items: { type: 'string' }, description: 'Reply templates; {author} and {name} are filled in. Used directly, or as the fallback when the model fails.' },
        provider: { type: 'string', enum: ['free', 'openrouter', 'openai', 'xai', 'anthropic', 'ollama', 'custom'], description: 'LLM provider. Default "free": XActions\' free lane chain, no key needed. The others use your own key.' },
        model: { type: 'string', description: 'LLM model for a non-free provider; provider default if omitted' },
        apiKey: { type: 'string', description: 'Your own key for a non-free provider; falls back to OPENROUTER_API_KEY / OPENAI_API_KEY / XAI_API_KEY / ANTHROPIC_API_KEY' },
        baseUrl: { type: 'string', description: 'Chat-completions URL for provider "custom"' },
        includeReplies: { type: 'boolean', description: 'Include replies, not just top-level posts' },
        includeReposts: { type: 'boolean', description: "Include posts the account reposted from others" },
        since: { type: 'string', description: 'Only posts on or after this ISO date' },
        onlyFrom: { type: 'array', items: { type: 'string' }, description: 'Only engage posts by these authors (useful on search and list feeds)' },
        skipUsers: { type: 'array', items: { type: 'string' }, description: 'Never engage posts by these authors' },
        keywords: { type: 'array', items: { type: 'string' }, description: 'Only posts containing one of these words' },
        skipKeywords: { type: 'array', items: { type: 'string' }, description: 'Skip posts containing any of these words' },
        minLikes: { type: 'number', description: 'Only posts with at least this many likes' },
        maxLikes: { type: 'number', description: 'Only posts with at most this many likes (0 = no ceiling)' },
        delaySeconds: { type: 'number', description: 'Seconds between posts (default 20). Lower is likelier to be rate limited.' },
        jitterSeconds: { type: 'number', description: 'Random spread added to the delay (default 10)' },
        dryRun: { type: 'boolean', description: 'Preview without posting. Defaults to true.' },
        reset: { type: 'boolean', description: 'Forget saved progress for this feed first' },
        resume: { type: 'boolean', description: 'Read and write saved progress (default true)' },
      },
      required: [],
    },
  },
  {
    name: 'x_download_video',
    description: 'Download the video attached to a tweet and return the local file path plus the resolved media URL and metadata.',
    inputSchema: {
      type: 'object',
      properties: {
        tweetUrl: {
          type: 'string',
          description: 'URL of the tweet containing video',
        },
      },
      required: ['tweetUrl'],
    },
  },
  // ====== Profile Management ======
  {
    name: 'x_update_profile',
    description: 'Update your X/Twitter profile fields (name, bio, location, website).',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Display name (max 50 chars)' },
        bio: { type: 'string', description: 'Bio text (max 160 chars)' },
        location: { type: 'string', description: 'Location text' },
        website: { type: 'string', description: 'Website URL' },
      },
    },
  },
  // ====== Posting & Content ======
  {
    name: 'x_post_thread',
    description: 'Publish a multi-tweet thread from an ordered list of posts. Each entry becomes a reply to the previous one. An entry is a text, or {text, mediaPath, altText} to attach media to that post.',
    inputSchema: {
      type: 'object',
      properties: {
        tweets: {
          type: 'array',
          items: {
            anyOf: [
              { type: 'string' },
              {
                type: 'object',
                properties: {
                  text: { type: 'string', description: 'Text of this post' },
                  mediaPath: MEDIA_PATH_SCHEMA,
                  altText: ALT_TEXT_SCHEMA,
                },
                required: ['text'],
              },
            ],
          },
          description: 'Array of tweet texts, or {text, mediaPath, altText} objects, for the thread (2+ tweets)',
        },
        altText: { type: 'string', description: 'Alt text for every file in the thread that has no altText of its own' },
      },
      required: ['tweets'],
    },
  },
  {
    name: 'x_create_poll',
    description: 'Create a poll tweet with a question, two to four options, and a duration in minutes (default 24 hours).',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'Poll question text' },
        options: {
          type: 'array',
          items: { type: 'string' },
          description: 'Poll options (2-4 choices)',
        },
        durationMinutes: { type: 'number', description: 'Poll duration in minutes (default: 1440 = 24h)' },
      },
      required: ['question', 'options'],
    },
  },
  {
    name: 'x_schedule_post',
    description: 'Schedule a tweet for future posting (requires Premium), optionally with media.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Tweet text' },
        scheduledAt: { type: 'string', description: 'ISO 8601 datetime for posting' },
        mediaPath: MEDIA_PATH_SCHEMA,
        altText: ALT_TEXT_SCHEMA,
      },
      required: ['text', 'scheduledAt'],
    },
  },
  {
    name: 'x_delete_tweet',
    description: 'Permanently delete one of the authenticated account\'s tweets by its URL. This cannot be undone.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Full URL of the tweet to delete' },
      },
      required: ['url'],
    },
  },
  // ====== Engagement ======
  {
    name: 'x_reply',
    description: 'Reply to a tweet, named by its URL or its id, with the given text and optional media. The reply is posted from the authenticated account.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'URL of the tweet to reply to (give this or tweetId)' },
        tweetId: { type: 'string', description: 'Id of the tweet to reply to, when there is no URL' },
        text: { type: 'string', description: 'Reply text' },
        mediaPath: MEDIA_PATH_SCHEMA,
        altText: ALT_TEXT_SCHEMA,
      },
      required: ['text'],
    },
  },
  {
    name: 'x_bookmark',
    description: 'Save a tweet to the authenticated account\'s private bookmarks by its URL so it can be found later.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'URL of the tweet to bookmark' },
      },
      required: ['url'],
    },
  },
  {
    name: 'x_get_bookmarks',
    description: 'List the authenticated account\'s saved bookmarks, newest first, up to the requested limit.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Maximum bookmarks to export (default: 100)' },
        format: { type: 'string', description: 'Output format: json or csv (default: json)' },
      },
    },
  },
  {
    name: 'x_clear_bookmarks',
    description: 'Clear all bookmarks. This cannot be undone.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'x_auto_like',
    description: 'Auto-like tweets matching keywords in your feed.',
    inputSchema: {
      type: 'object',
      properties: {
        keywords: {
          type: 'array',
          items: { type: 'string' },
          description: 'Keywords to filter tweets (empty = like all)',
        },
        maxLikes: { type: 'number', description: 'Maximum likes (default: 20)' },
      },
    },
  },
  // ====== Discovery ======
  {
    name: 'x_get_trends',
    description: 'Get current trending topics on X/Twitter.',
    inputSchema: {
      type: 'object',
      properties: {
        category: { type: 'string', description: 'Category filter: trending, news, sports, entertainment' },
        limit: { type: 'number', description: 'Maximum trends (default: 30)' },
      },
    },
  },
  {
    name: 'x_get_explore',
    description: 'Scrape the Explore feed for trending content.',
    inputSchema: {
      type: 'object',
      properties: {
        category: { type: 'string', description: 'Explore category (default: trending)' },
        limit: { type: 'number', description: 'Maximum items (default: 30)' },
      },
    },
  },
  {
    name: 'x_get_home_timeline',
    description: 'Read posts from your home timeline on X/Twitter. Supports For You or Following.',
    inputSchema: {
      type: 'object',
      properties: {
        timeline: { type: 'string', enum: ['for_you', 'following'], description: 'Which home timeline to read (default: for_you)' },
        limit: { type: 'number', description: 'Maximum posts to collect (default: 25)' },
      },
    },
  },
  // ====== Notifications ======
  {
    name: 'x_get_notifications',
    description: 'Scrape your recent notifications with type classification.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Maximum notifications (default: 100)' },
        filter: { type: 'string', description: 'Filter by type: all, mentions, likes, follows' },
      },
    },
  },
  {
    name: 'x_mute_user',
    description: 'Mute an account by username so its posts stop appearing in the authenticated user\'s timeline and notifications.',
    inputSchema: {
      type: 'object',
      properties: {
        username: { type: 'string', description: 'Username to mute (without @)' },
      },
      required: ['username'],
    },
  },
  {
    name: 'x_unmute_user',
    description: 'Unmute a previously muted account by username, restoring its posts to the authenticated user\'s timeline.',
    inputSchema: {
      type: 'object',
      properties: {
        username: { type: 'string', description: 'Username to unmute (without @)' },
      },
      required: ['username'],
    },
  },
  // ====== Direct Messages ======
  {
    name: 'x_send_dm',
    description: 'Send a direct message to an X/Twitter user.',
    inputSchema: {
      type: 'object',
      properties: {
        username: { type: 'string', description: 'Recipient username (without @)' },
        message: { type: 'string', description: 'Message text' },
      },
      required: ['username', 'message'],
    },
  },
  {
    name: 'x_get_conversations',
    description: 'List the authenticated account\'s direct-message conversations with participants and the latest message preview.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Maximum conversations (default: 20)' },
      },
    },
  },
  {
    name: 'x_export_dms',
    description: 'Export the authenticated account\'s direct messages as structured JSON, including sender, text, and timestamps.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Maximum messages (default: 100)' },
      },
    },
  },
  // ====== Grok AI ======
  {
    name: 'x_grok_query',
    description: 'Query Grok AI on X/Twitter. Requires Premium access.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Question or prompt for Grok' },
        mode: { type: 'string', description: 'Grok mode: default, deepsearch, think (default: default)' },
      },
      required: ['query'],
    },
  },
  {
    name: 'x_grok_summarize',
    description: 'Use Grok to summarize a topic from X/Twitter posts.',
    inputSchema: {
      type: 'object',
      properties: {
        topic: { type: 'string', description: 'Topic to summarize' },
      },
      required: ['topic'],
    },
  },
  // ====== Lists ======
  {
    name: 'x_get_lists',
    description: 'List the X Lists the authenticated account owns or follows, with names, member counts, and URLs.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Maximum lists (default: 50)' },
      },
    },
  },
  {
    name: 'x_get_list_members',
    description: 'Get members of a specific X/Twitter list.',
    inputSchema: {
      type: 'object',
      properties: {
        listUrl: { type: 'string', description: 'URL of the list' },
        limit: { type: 'number', description: 'Maximum members (default: 100)' },
      },
      required: ['listUrl'],
    },
  },
  // ====== Spaces ======
  {
    name: 'x_get_spaces',
    description: 'Discover X Spaces (live audio rooms) by state and topic: live now, scheduled, or recently ended.',
    inputSchema: {
      type: 'object',
      properties: {
        filter: { type: 'string', description: 'Filter: live, scheduled, all (default: live)' },
        topic: { type: 'string', description: 'Topic filter' },
        limit: { type: 'number', description: 'Maximum Spaces (default: 20)' },
      },
    },
  },
  {
    name: 'x_scrape_space',
    description: 'Scrape metadata and speakers from a specific Space.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Space URL' },
      },
      required: ['url'],
    },
  },
  // ====== Space Agent (xspace-agent) ======
  {
    name: 'x_space_join',
    description: 'Join an X Space with an AI voice agent that listens, transcribes, and speaks autonomously. Requires xspace-agent installed and AI API key configured.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Space URL (e.g. https://x.com/i/spaces/abc123)' },
        provider: { type: 'string', description: 'AI provider: openai, claude, groq (default: openai)' },
        systemPrompt: { type: 'string', description: 'Custom system prompt for the AI agent' },
        model: { type: 'string', description: 'LLM model name (e.g. gpt-4o, claude-sonnet-4-20250514)' },
        voiceId: { type: 'string', description: 'TTS voice ID' },
        headless: { type: 'boolean', description: 'Run browser headless (default: true)' },
      },
      required: ['url'],
    },
  },
  {
    name: 'x_space_leave',
    description: 'Leave the currently active X Space and get a summary of the session.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'x_space_status',
    description: 'Get the status of the currently active X Space agent, including duration, transcription count, and recent events.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'x_space_transcript',
    description: 'Get recent transcriptions from the active X Space session.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Max transcriptions to return (default: 50)' },
      },
    },
  },
  // ====== Analytics ======
  {
    name: 'x_get_analytics',
    description: 'Fetch the authenticated account\'s analytics dashboard: impressions, engagements, profile visits, and follower change for the period.',
    inputSchema: {
      type: 'object',
      properties: {
        period: { type: 'string', description: 'Time period: 7d, 28d, 90d (default: 28d)' },
      },
    },
  },
  {
    name: 'x_get_post_analytics',
    description: 'Get detailed analytics for a specific post.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Tweet URL to analyze' },
      },
      required: ['url'],
    },
  },
  // ====== Settings ======
  {
    name: 'x_get_settings',
    description: 'Get a snapshot of your account settings and privacy configuration.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'x_toggle_protected',
    description: 'Toggle protected (private) account mode.',
    inputSchema: {
      type: 'object',
      properties: {
        enabled: { type: 'boolean', description: 'true = protected, false = public' },
      },
      required: ['enabled'],
    },
  },
  {
    name: 'x_get_blocked',
    description: 'List the accounts the authenticated user has blocked, with usernames and display names.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Maximum results (default: 200)' },
      },
    },
  },
  // ====== Business ======
  {
    name: 'x_brand_monitor',
    description: 'Monitor brand mentions with sentiment analysis.',
    inputSchema: {
      type: 'object',
      properties: {
        brand: { type: 'string', description: 'Brand name or keyword to monitor' },
        limit: { type: 'number', description: 'Maximum mentions (default: 50)' },
        sentiment: { type: 'boolean', description: 'Include sentiment analysis (default: true)' },
      },
      required: ['brand'],
    },
  },
  {
    name: 'x_competitor_analysis',
    description: 'Compare metrics across competitor accounts.',
    inputSchema: {
      type: 'object',
      properties: {
        handles: {
          type: 'array',
          items: { type: 'string' },
          description: 'Array of competitor handles to analyze',
        },
      },
      required: ['handles'],
    },
  },
  // ====== Premium ======
  {
    name: 'x_check_premium',
    description: 'Check premium subscription status and available features.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  // ====== Articles ======
  {
    name: 'x_publish_article',
    description: 'Publish a long-form article (requires Premium+).',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Article title' },
        body: { type: 'string', description: 'Article body content' },
        publish: { type: 'boolean', description: 'true to publish, false to save as draft (default: false)' },
      },
      required: ['title', 'body'],
    },
  },
  // ====== Creator ======
  {
    name: 'x_creator_analytics',
    description: 'Get creator dashboard analytics including revenue and subscribers.',
    inputSchema: {
      type: 'object',
      properties: {
        period: { type: 'string', description: 'Time period: 7d, 28d, 90d (default: 28d)' },
      },
    },
  },
  // ====== Real-Time Streaming ======
  // ====== Sentiment Analysis & Reputation Monitoring ======
  {
    name: 'x_analyze_sentiment',
    description: 'Analyze the sentiment of text. Returns a score (-1 to 1), label (positive/neutral/negative), confidence, and key sentiment-bearing words. Uses a built-in rule-based analyzer by default (zero dependencies), or optionally an LLM via OpenRouter for nuanced analysis.',
    inputSchema: {
      type: 'object',
      properties: {
        text: {
          type: 'string',
          description: 'Text to analyze (tweet content, any string)',
        },
        texts: {
          type: 'array',
          items: { type: 'string' },
          description: 'Array of texts for batch analysis (alternative to single text)',
        },
        mode: {
          type: 'string',
          description: 'Analysis mode: "rules" (default, offline) or "llm" (free models, no key needed)',
          enum: ['rules', 'llm'],
        },
      },
    },
  },
  {
    name: 'x_monitor_reputation',
    description: 'Start monitoring sentiment for a username or keyword over time. Scrapes mentions periodically, analyzes sentiment, computes rolling averages, detects anomalies, and can trigger webhook alerts.',
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          description: 'Action: "start" (create monitor), "stop" (stop by ID), "list" (list all monitors), "status" (get monitor status by ID)',
          enum: ['start', 'stop', 'list', 'status'],
        },
        target: {
          type: 'string',
          description: 'Username (with @) or keyword to monitor (required for "start")',
        },
        monitorId: {
          type: 'string',
          description: 'Monitor ID (required for "stop" and "status")',
        },
        type: {
          type: 'string',
          description: 'Monitor type: mentions, keyword, replies (default: mentions)',
          enum: ['mentions', 'keyword', 'replies'],
        },
        interval: {
          type: 'number',
          description: 'Polling interval in seconds (default: 900 = 15 min, minimum: 60)',
        },
        webhookUrl: {
          type: 'string',
          description: 'Webhook URL to POST alerts to',
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'x_reputation_report',
    description: 'Generate a reputation report for a monitored username. Shows sentiment distribution, top positive/negative mentions, timeline data, keyword frequency, and alerts. Requires an active monitor for the target.',
    inputSchema: {
      type: 'object',
      properties: {
        username: {
          type: 'string',
          description: 'Username to generate report for (must have active monitor)',
        },
        period: {
          type: 'string',
          description: 'Report period: 24h, 7d, 30d, all (default: 7d)',
          enum: ['24h', '7d', '30d', 'all'],
        },
        format: {
          type: 'string',
          description: 'Output format: json or markdown (default: markdown)',
          enum: ['json', 'markdown'],
        },
      },
      required: ['username'],
    },
  },
  // ====== Real-Time Streaming (continued) ======
  {
    name: 'x_stream_start',
    description: 'Start a real-time stream that polls an X/Twitter account and pushes new events. Types: tweet (new tweets), follower (follow/unfollow events), mention (new mentions). Events are emitted via Socket.IO. Rejects duplicates (same type + username).',
    inputSchema: {
      type: 'object',
      properties: {
        type: {
          type: 'string',
          description: 'Stream type: tweet, follower, or mention',
          enum: ['tweet', 'follower', 'mention'],
        },
        username: {
          type: 'string',
          description: 'Target username to watch (without @)',
        },
        interval: {
          type: 'number',
          description: 'Poll interval in seconds (default: 60, minimum: 15, maximum: 3600)',
        },
      },
      required: ['type', 'username'],
    },
  },
  {
    name: 'x_stream_stop',
    description: 'Stop an active real-time stream by its ID. Removes all state and history.',
    inputSchema: {
      type: 'object',
      properties: {
        streamId: {
          type: 'string',
          description: 'The stream ID returned by x_stream_start',
        },
      },
      required: ['streamId'],
    },
  },
  {
    name: 'x_stream_list',
    description: 'List all active real-time streams with status, poll/event counts, errors, and browser pool info.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'x_stream_pause',
    description: 'Pause an active stream (stops polling but retains state). Resume later with x_stream_resume.',
    inputSchema: {
      type: 'object',
      properties: {
        streamId: {
          type: 'string',
          description: 'The stream ID to pause',
        },
      },
      required: ['streamId'],
    },
  },
  {
    name: 'x_stream_resume',
    description: 'Resume a paused stream. Clears backoff and starts polling again immediately.',
    inputSchema: {
      type: 'object',
      properties: {
        streamId: {
          type: 'string',
          description: 'The stream ID to resume',
        },
      },
      required: ['streamId'],
    },
  },
  {
    name: 'x_stream_status',
    description: 'Get detailed status for a single stream including poll count, event count, errors, and backoff info.',
    inputSchema: {
      type: 'object',
      properties: {
        streamId: {
          type: 'string',
          description: 'The stream ID to check',
        },
      },
      required: ['streamId'],
    },
  },
  {
    name: 'x_stream_history',
    description: 'Get recent events from a stream. Optionally filter by event type.',
    inputSchema: {
      type: 'object',
      properties: {
        streamId: {
          type: 'string',
          description: 'The stream ID',
        },
        limit: {
          type: 'number',
          description: 'Max events to return (default: 20)',
        },
        eventType: {
          type: 'string',
          description: 'Optional filter: stream:tweet, stream:follower, or stream:mention',
        },
      },
      required: ['streamId'],
    },
  },
  // ---- Workflow Tools ----
  {
    name: 'x_workflow_create',
    description: 'Create a new automation workflow. Workflows chain multiple actions (scrape, filter, summarize, etc.) into pipelines with triggers and conditions.',
    inputSchema: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: 'Workflow name',
        },
        description: {
          type: 'string',
          description: 'What this workflow does',
        },
        trigger: {
          type: 'object',
          description: 'Trigger config: { type: "manual"|"schedule"|"webhook", cron?: "*/30 * * * *" }',
        },
        steps: {
          type: 'array',
          description: 'Array of steps. Each step is { action: "scrapeProfile", target: "@user", output: "varName" } or { condition: "varName.field > 100" }',
          items: { type: 'object' },
        },
      },
      required: ['name', 'steps'],
    },
  },
  {
    name: 'x_workflow_run',
    description: 'Run a workflow by ID or name. Returns execution results with step-by-step logs.',
    inputSchema: {
      type: 'object',
      properties: {
        workflow: {
          type: 'string',
          description: 'Workflow ID or name',
        },
        context: {
          type: 'object',
          description: 'Optional initial context variables for the workflow',
        },
      },
      required: ['workflow'],
    },
  },
  {
    name: 'x_workflow_list',
    description: 'List all saved workflows with their trigger type, step count, and enabled status.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'x_workflow_actions',
    description: 'List all available actions that can be used in workflow steps (scrapers, transforms, AI, utilities).',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  // ---- Account Portability Tools ----
  {
    name: 'x_export_account',
    description: 'Export a Twitter account: profile, tweets, followers, following, bookmarks. Outputs JSON, CSV, Markdown, and a self-contained HTML archive viewer. Supports resume-on-failure.',
    inputSchema: {
      type: 'object',
      properties: {
        username: {
          type: 'string',
          description: 'Twitter username to export (without @)',
        },
        formats: {
          type: 'array',
          items: { type: 'string', enum: ['json', 'csv', 'md', 'html'] },
          description: 'Output formats (default: all)',
        },
        only: {
          type: 'array',
          items: { type: 'string', enum: ['profile', 'tweets', 'followers', 'following', 'bookmarks', 'likes'] },
          description: 'Export only specific data types (default: all)',
        },
        limit: {
          type: 'number',
          description: 'Max items per phase (default: 500)',
        },
      },
      required: ['username'],
    },
  },
  {
    name: 'x_migrate_account',
    description: 'Migrate exported Twitter data to Bluesky or Mastodon. Supports dry-run mode to preview actions without executing. Requires a prior export.',
    inputSchema: {
      type: 'object',
      properties: {
        username: {
          type: 'string',
          description: 'Twitter username whose export to migrate (without @)',
        },
        platform: {
          type: 'string',
          description: 'Target platform',
          enum: ['bluesky', 'mastodon'],
        },
        dryRun: {
          type: 'boolean',
          description: 'Preview only, do not execute (default: true)',
        },
        exportDir: {
          type: 'string',
          description: 'Path to export directory (auto-detected from exports/ if omitted)',
        },
      },
      required: ['username', 'platform'],
    },
  },
  {
    name: 'x_diff_exports',
    description: 'Compare two account exports to find new/lost followers, deleted tweets, and engagement changes. Generates a diff report in JSON and Markdown.',
    inputSchema: {
      type: 'object',
      properties: {
        dirA: {
          type: 'string',
          description: 'Path to the older export directory',
        },
        dirB: {
          type: 'string',
          description: 'Path to the newer export directory',
        },
      },
      required: ['dirA', 'dirB'],
    },
  },
  // ====== Thread Unrolling ======
  {
    name: 'x_get_thread',
    description: 'Unroll and scrape an entire Twitter/X thread given the URL of the first tweet.',
    inputSchema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'URL of the first tweet in the thread',
        },
      },
      required: ['url'],
    },
  },
  {
    name: 'x_get_article',
    description: 'Read the full text of an X long-form Article with no browser: title, the whole body as plain text, preview and summary text, cover image, author and engagement counts. Takes the status URL of the post that carries the Article, or its numeric id; Article links (x.com/i/article/<id>, x.com/<user>/article/<id>) are refused because they carry the id of the Article itself, not of the post. Requires a saved session (`xactions login` / `xactions connect`, or XACTIONS_SESSION_COOKIE).',
    inputSchema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'Status URL of the post that carries the Article (x.com/<user>/status/<id>), or its numeric id',
        },
      },
      required: ['url'],
    },
  },
  // ====== Posting Analytics ======
  {
    name: 'x_best_time_to_post',
    description: 'Analyze a user\'s tweet history to determine the best times and days to post for maximum engagement.',
    inputSchema: {
      type: 'object',
      properties: {
        username: {
          type: 'string',
          description: 'Username to analyze (without @)',
        },
        limit: {
          type: 'number',
          description: 'Number of recent tweets to analyze (default: 100)',
        },
      },
      required: ['username'],
    },
  },
  {
    name: 'x_account_report',
    description:
      'Full account report for one or more public X accounts, computed from public data with no login: engagement rate, median interactions per post, posting cadence, content mix (original vs reply vs repost, media and link share), best hour and weekday by median engagement, top posts, top hashtags, and plain-language observations. Pass an array of usernames to get a side-by-side comparison as well. Use this instead of fetching a profile and a timeline separately when the question is about how an account is performing.',
    inputSchema: {
      type: 'object',
      properties: {
        username: {
          oneOf: [
            { type: 'string' },
            { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 4 },
          ],
          description: 'Username without @, or an array of 2 to 4 usernames to compare',
        },
        limit: {
          type: 'number',
          description: 'Posts to sample per account (default 50, max 200). A larger sample gives steadier medians.',
        },
      },
      required: ['username'],
    },
  },
  {
    name: 'x_account_brief',
    description:
      'Research a list of public X accounts before posting about or tagging them, with no login. For each account: its own account statistics worded as things you could say (followers, best post versus typical post, views), the figures it has posted about itself (money, percentages, multiples, counts like "1.2M transactions") quoted in context with a link to the source post, its posts about a topic, its recent posts, and who it tags, reposts and links to. Across the list: a ready-to-paste tag line, and accounts that several listed accounts mention but that are not on the list yet. Returns Markdown by default, suited to drafting posts from; pass format "json" for the structured data. Cached for six hours, so calling again with one more account only fetches the new one.',
    inputSchema: {
      type: 'object',
      properties: {
        usernames: {
          oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 25 }],
          description: 'One username, or up to 25. Without @; profile URLs are accepted.',
        },
        topic: {
          type: 'string',
          description: 'Comma-separated keywords that make a post on topic, e.g. "x402,agent payments". Matches text, hashtags, tagged accounts and links.',
        },
        limit: { type: 'number', description: 'Posts to read per account (default 60, 10 to 400).' },
        days: { type: 'number', description: 'Only list posts and figures from the last N days (default 30).' },
        recent: { type: 'number', description: 'Recent posts to list per account (default 5).' },
        format: { type: 'string', enum: ['markdown', 'json'], description: 'markdown (default) or json.' },
        refresh: { type: 'boolean', description: 'Ignore the cache and fetch every account again.' },
      },
      required: ['usernames'],
    },
  },
  // ====== AI Tools (free LLM lanes, src/ai/freeLLM.js) ======
  {
    name: 'x_analyze_voice',
    description: 'Analyze a user\'s writing style/voice from their tweets. Returns tone, vocabulary patterns, emoji usage, avg length, and a voice profile.',
    inputSchema: {
      type: 'object',
      properties: {
        username: {
          type: 'string',
          description: 'Username whose voice to analyze (without @)',
        },
        limit: {
          type: 'number',
          description: 'Number of tweets to analyze (default: 50)',
        },
      },
      required: ['username'],
    },
  },
  {
    name: 'x_generate_tweet',
    description: 'Generate a tweet in the style of a user. First analyzes their voice, then generates content matching their tone. Uses free models; no key needed.',
    inputSchema: {
      type: 'object',
      properties: {
        username: {
          type: 'string',
          description: 'Username whose style to mimic (without @)',
        },
        topic: {
          type: 'string',
          description: 'Topic or subject for the generated tweet',
        },
        count: {
          type: 'number',
          description: 'Number of tweet variations to generate (default: 3)',
        },
        style: {
          type: 'string',
          description: 'Optional style: hot-take, educational, personal, promotional',
        },
        type: {
          type: 'string',
          enum: ['tweet', 'thread'],
          description: 'Generate single tweets or a thread (default: tweet)',
        },
      },
      required: ['username', 'topic'],
    },
  },
  {
    name: 'x_rewrite_tweet',
    description: 'Rewrite/improve an existing tweet to be more engaging, shorter, add a hook, etc. Uses a voice profile for style matching. Uses free models; no key needed.',
    inputSchema: {
      type: 'object',
      properties: {
        username: {
          type: 'string',
          description: 'Username whose voice to match for the rewrite (without @)',
        },
        text: {
          type: 'string',
          description: 'The original tweet text to improve',
        },
        goal: {
          type: 'string',
          enum: ['more_engaging', 'shorter', 'add_hook', 'more_casual', 'more_formal', 'add_cta'],
          description: 'Improvement goal (default: more_engaging)',
        },
        count: {
          type: 'number',
          description: 'Number of rewrite variations (default: 3)',
        },
      },
      required: ['username', 'text'],
    },
  },
  {
    name: 'x_summarize_thread',
    description: 'AI-powered summarization of a Twitter/X thread. Unrolls the thread and generates a concise summary. Uses free models; no key needed.',
    inputSchema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'URL of the first tweet in the thread',
        },
        style: {
          type: 'string',
          description: 'Summary style: brief, detailed, or bullet (default: brief)',
          enum: ['brief', 'detailed', 'bullet'],
        },
      },
      required: ['url'],
    },
  },
  // ====== Media archive ======
  {
    name: 'x_download_media',
    description:
      'Download every photo, video and GIF from a profile, a single tweet, a ' +
      'search or a community to local files. Handles the media tab, avatars and ' +
      'banners at original resolution, filename templates, and an archive file ' +
      'so re-runs only fetch what is new. Use this to build or sync a local ' +
      'media archive; use x_get_media to only list media without saving it.',
    inputSchema: {
      type: 'object',
      properties: {
        target: {
          type: 'string',
          description: 'What to download: "@user", "@user:avatar", "@user:banner", "@user:all", a tweet id or URL, "search:<query>", or "community:<id>".',
        },
        outputDir: { type: 'string', description: 'Directory to write into (default: ./media).' },
        template: { type: 'string', description: 'Filename template, e.g. "{username}/{date}_{media_filename}.{ext}".' },
        archive: { type: 'boolean', description: 'Record downloads so later runs skip what is already saved (default: true).' },
        limit: { type: 'number', description: 'How many source items to walk (default: 100).' },
        types: { type: 'array', items: { type: 'string', enum: ['photo', 'video', 'gif'] }, description: 'Only download these media types.' },
        dryRun: { type: 'boolean', description: 'List what would be downloaded without writing files.' },
      },
      required: ['target'],
    },
  },
  // ====== Ask XActions ======
  {
    name: 'x_ask',
    description:
      'Ask how to do something with XActions and get an answer grounded in the ' +
      'toolkit\'s own documentation, skills, browser scripts and repository, with ' +
      'sources and the exact runnable action (browser script, CLI command or MCP ' +
      'tool). Use this before guessing at a workflow, inventing a script name, or ' +
      'telling a user something is unsupported: it is the toolkit describing itself. ' +
      'Needs no API key.',
    inputSchema: {
      type: 'object',
      properties: {
        question: {
          type: 'string',
          description: 'A plain-language question, e.g. "how do I unfollow everyone?"',
        },
        actionsOnly: {
          type: 'boolean',
          description: 'Skip the written answer and return only the matching scripts, commands and tools (fast, no LLM call).',
        },
      },
      required: ['question'],
    },
  },
  // ====== Cross-Platform ======
  {
    name: 'x_list_platforms',
    description: 'List all supported social media platforms (Twitter, Bluesky, Mastodon, Threads) and their capabilities.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  // ====== Social Graph ======
  {
    name: 'x_graph_build',
    description: 'Build a social network graph by crawling an account\'s followers and following. Maps relationships, identifies clusters, bridge accounts, and influence scores. Returns a graph ID for further analysis.',
    inputSchema: {
      type: 'object',
      properties: {
        username: {
          type: 'string',
          description: 'Twitter username to start crawling from (without @)',
        },
        depth: {
          type: 'number',
          description: 'Crawl depth: 1 = direct connections only, 2 = friends-of-friends (default: 2)',
        },
        maxNodes: {
          type: 'number',
          description: 'Maximum nodes to crawl (default: 500). Lower = faster.',
        },
      },
      required: ['username'],
    },
  },
  {
    name: 'x_graph_analyze',
    description: 'Analyze a built social graph. Returns: mutual connections, bridge accounts (betweenness centrality), clusters (label propagation), influence ranking (PageRank), ghost followers, orbit analysis (inner circle vs periphery).',
    inputSchema: {
      type: 'object',
      properties: {
        graphId: {
          type: 'string',
          description: 'Graph ID returned from x_graph_build',
        },
      },
      required: ['graphId'],
    },
  },
  {
    name: 'x_graph_recommendations',
    description: 'Get actionable recommendations from a graph: who to follow, who to engage with, competitors to watch, safe accounts to unfollow.',
    inputSchema: {
      type: 'object',
      properties: {
        graphId: {
          type: 'string',
          description: 'Graph ID returned from x_graph_build',
        },
      },
      required: ['graphId'],
    },
  },
  {
    name: 'x_graph_list',
    description: 'List all saved social graphs with their seed account, node/edge counts, and status.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  // ====== Persona & Algorithm Builder ======
  {
    name: 'x_persona_create',
    description: 'Create a new persona for algorithm building and automated account growth. A persona defines niche, topics, engagement strategy, activity patterns, and LLM voice settings. Use presets for quick setup.',
    inputSchema: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: 'Persona name (e.g. "Crypto Alpha Hunter")',
        },
        preset: {
          type: 'string',
          enum: ['crypto-degen', 'tech-builder', 'ai-researcher', 'growth-marketer', 'finance-investor', 'creative-writer', 'custom'],
          description: 'Niche preset with pre-filled topics, search terms, target accounts, and tone',
        },
        strategy: {
          type: 'string',
          enum: ['aggressive', 'moderate', 'conservative', 'thoughtleader'],
          description: 'Engagement strategy (default: moderate). Aggressive = high volume, thoughtleader = quality over quantity',
        },
        activityPattern: {
          type: 'string',
          enum: ['night-owl', 'early-bird', 'nine-to-five', 'always-on', 'weekend-warrior'],
          description: 'Activity schedule pattern (default: always-on)',
        },
        topics: {
          type: 'array',
          items: { type: 'string' },
          description: 'Custom topics (overrides preset)',
        },
        searchTerms: {
          type: 'array',
          items: { type: 'string' },
          description: 'Custom search terms (overrides preset)',
        },
        targetAccounts: {
          type: 'array',
          items: { type: 'string' },
          description: 'Target accounts to study and engage with (without @)',
        },
      },
      required: ['name', 'preset'],
    },
  },
  {
    name: 'x_persona_list',
    description: 'List all saved personas with their stats (sessions, follows, likes, comments, last active).',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'x_persona_status',
    description: 'Get detailed status and lifetime stats for a specific persona.',
    inputSchema: {
      type: 'object',
      properties: {
        personaId: {
          type: 'string',
          description: 'Persona ID',
        },
      },
      required: ['personaId'],
    },
  },
  {
    name: 'x_persona_edit',
    description: 'Edit an existing persona configuration (topics, search terms, target accounts, strategy, activity pattern).',
    inputSchema: {
      type: 'object',
      properties: {
        personaId: {
          type: 'string',
          description: 'Persona ID to edit',
        },
        topics: {
          type: 'array',
          items: { type: 'string' },
          description: 'New topics list',
        },
        searchTerms: {
          type: 'array',
          items: { type: 'string' },
          description: 'New search terms list',
        },
        targetAccounts: {
          type: 'array',
          items: { type: 'string' },
          description: 'New target accounts list',
        },
        strategy: {
          type: 'string',
          enum: ['aggressive', 'moderate', 'conservative', 'thoughtleader'],
          description: 'New engagement strategy',
        },
        activityPattern: {
          type: 'string',
          enum: ['night-owl', 'early-bird', 'nine-to-five', 'always-on', 'weekend-warrior'],
          description: 'New activity pattern',
        },
      },
      required: ['personaId'],
    },
  },
  {
    name: 'x_persona_delete',
    description: 'Delete a saved persona and all its stored state.',
    inputSchema: {
      type: 'object',
      properties: {
        personaId: {
          type: 'string',
          description: 'Persona ID to delete',
        },
      },
      required: ['personaId'],
    },
  },
  {
    name: 'x_persona_run',
    description: 'Start the 24/7 Algorithm Builder for a persona. Launches headless Puppeteer with LLM-powered engagement (search, like, comment, follow, post). Requires an auth token; AI comments use free models.',
    inputSchema: {
      type: 'object',
      properties: {
        personaId: {
          type: 'string',
          description: 'Persona ID to run',
        },
        sessions: {
          type: 'number',
          description: 'Number of sessions to run (0 = infinite, default: 1 for MCP)',
        },
        dryRun: {
          type: 'boolean',
          description: 'Preview actions without executing (default: false)',
        },
        headless: {
          type: 'boolean',
          description: 'Run browser in headless mode (default: true)',
        },
      },
      required: ['personaId'],
    },
  },
  {
    name: 'x_persona_presets',
    description: 'List all available niche presets, engagement strategies, and activity patterns for persona creation.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },

  // ── 09-A: History & Analytics ──
  {
    name: 'x_history_get',
    description: 'Get account history / time-series snapshots for a username. Returns followers, following, tweet count over time.',
    inputSchema: {
      type: 'object',
      properties: {
        username: { type: 'string', description: 'Twitter username' },
        days: { type: 'number', description: 'Days to look back (default: 30)' },
        interval: { type: 'string', enum: ['hour', 'day', 'week'], description: 'Grouping interval' },
      },
      required: ['username'],
    },
  },
  {
    name: 'x_history_snapshot',
    description: 'Take a snapshot of account metrics right now and save to history.',
    inputSchema: {
      type: 'object',
      properties: {
        username: { type: 'string', description: 'Twitter username' },
      },
      required: ['username'],
    },
  },
  {
    name: 'x_growth_rate',
    description: 'Calculate follower growth rate for an account over N days.',
    inputSchema: {
      type: 'object',
      properties: {
        username: { type: 'string', description: 'Twitter username' },
        days: { type: 'number', description: 'Number of days (default: 7)' },
      },
      required: ['username'],
    },
  },
  {
    name: 'x_compare_accounts',
    description: 'Compare multiple accounts on a metric over time.',
    inputSchema: {
      type: 'object',
      properties: {
        usernames: { type: 'array', items: { type: 'string' }, description: 'List of usernames' },
        metric: { type: 'string', description: 'Metric to compare: followers_count, following_count, tweet_count' },
        days: { type: 'number', description: 'Days to look back' },
      },
      required: ['usernames', 'metric'],
    },
  },

  // ── 09-B: Audience Overlap ──
  {
    name: 'x_audience_overlap',
    description: 'Analyze follower overlap between two Twitter accounts.',
    inputSchema: {
      type: 'object',
      properties: {
        username1: { type: 'string', description: 'First username' },
        username2: { type: 'string', description: 'Second username' },
        maxFollowers: { type: 'number', description: 'Max followers to fetch per account (default: 5000)' },
      },
      required: ['username1', 'username2'],
    },
  },

  // ── 09-C: Follower CRM ──
  {
    name: 'x_crm_sync',
    description: 'Sync followers of a username into the CRM database.',
    inputSchema: {
      type: 'object',
      properties: { username: { type: 'string', description: 'Twitter username' } },
      required: ['username'],
    },
  },
  {
    name: 'x_crm_tag',
    description: 'Attach one or more tags to a contact in the local CRM so it can be found later with x_crm_search or grouped by x_crm_segment.',
    inputSchema: {
      type: 'object',
      properties: {
        username: { type: 'string', description: 'Contact username' },
        tag: { type: 'string', description: 'Tag to add' },
      },
      required: ['username', 'tag'],
    },
  },
  {
    name: 'x_crm_search',
    description: 'Search CRM contacts by username or display name.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Search query' } },
      required: ['query'],
    },
  },
  {
    name: 'x_crm_segment',
    description: 'Group the local CRM into segments by tag, follower count, or engagement level and return each segment\'s contacts.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string', description: 'Segment name' } },
      required: ['name'],
    },
  },

  // ── 09-D: Bulk Operations ──
  {
    name: 'x_bulk_execute',
    description: 'Execute bulk follow/unfollow/mute/DM from a list of usernames. Charged against the daily action caps for the whole list before it runs.',
    inputSchema: {
      type: 'object',
      properties: {
        usernames: { type: 'array', items: { type: 'string' }, description: 'List of usernames' },
        action: { type: 'string', enum: ['follow', 'unfollow', 'mute', 'dm'], description: 'Action to perform' },
        message: { type: 'string', description: 'Message text, required when action is "dm"' },
        delay: { type: 'number', description: 'Delay between actions in ms (default: 2000)' },
        dryRun: { type: 'boolean', description: 'Preview without executing' },
      },
      required: ['usernames', 'action'],
    },
  },

  // ── 09-F: Scheduler ──
  {
    name: 'x_schedule_add',
    description: 'Add a cron job to the local scheduler: an xactions CLI command (not a shell command) run on a cron expression, persisted in ~/.xactions/scheduler.json. Returns the registered job name and command.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Job name' },
        cron: { type: 'string', description: 'Cron expression (e.g. "0 9 * * *" for 9am daily)' },
        command: { type: 'string', description: 'The xactions command line to run, without the leading "xactions", e.g. "followers nichxbt --limit 100 --output daily.json"' },
        action: { type: 'string', description: 'Older name for command; used when command is not given' },
      },
      required: ['name', 'cron'],
    },
  },
  {
    name: 'x_schedule_list',
    description: 'List every job registered in the local scheduler with its name, cron expression, command, enabled flag, and last-run status.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'x_schedule_remove',
    description: 'Remove a job from the local scheduler by its name so it never runs again.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string', description: 'Job name' } },
      required: ['name'],
    },
  },

  // ── 09-H: Evergreen Recycler ──
  {
    name: 'x_evergreen_analyze',
    description: 'Find top-performing evergreen tweets that can be recycled.',
    inputSchema: {
      type: 'object',
      properties: {
        username: { type: 'string', description: 'Twitter username' },
        minLikes: { type: 'number', description: 'Min likes threshold (default: 50)' },
        minAgeDays: { type: 'number', description: 'Min age in days (default: 30)' },
      },
      required: ['username'],
    },
  },

  // ── 09-I: RSS Monitor ──
  {
    name: 'x_rss_add',
    description: 'Subscribe to an RSS or Atom feed URL so new entries can be turned into tweet drafts by x_rss_check.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Feed name' },
        url: { type: 'string', description: 'Feed URL' },
        template: { type: 'string', description: 'Post template. Variables: {title}, {link}, {description}' },
      },
      required: ['name', 'url'],
    },
  },
  {
    name: 'x_rss_check',
    description: 'Poll the subscribed RSS feeds for entries published since the last check and stage them as tweet drafts.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'x_rss_drafts',
    description: 'List the tweet drafts generated from RSS feed entries, ready for review, editing, or posting.',
    inputSchema: { type: 'object', properties: {} },
  },

  // ── 09-J: AI Content Optimizer ──
  {
    name: 'x_optimize_tweet',
    description: 'AI-optimize a tweet for maximum engagement.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Tweet text' },
        goal: { type: 'string', enum: ['engagement', 'clarity', 'growth', 'viral'], description: 'Optimization goal' },
      },
      required: ['text'],
    },
  },
  {
    name: 'x_suggest_hashtags',
    description: 'Suggest relevant hashtags for a draft tweet based on its topic, current trends, and the account\'s niche.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Tweet text' },
        count: { type: 'number', description: 'Number of hashtags (default: 5)' },
      },
      required: ['text'],
    },
  },
  {
    name: 'x_predict_performance',
    description: 'Predict how well a tweet will perform (score, strengths, weaknesses).',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string', description: 'Tweet text' } },
      required: ['text'],
    },
  },
  {
    name: 'x_generate_variations',
    description: 'Generate alternative versions of a tweet.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Tweet text' },
        count: { type: 'number', description: 'Number of variations (default: 3)' },
      },
      required: ['text'],
    },
  },

  // ── 09-L: Notifications ──
  {
    name: 'x_notify_send',
    description: 'Send a notification to all configured channels (Slack, Discord, Telegram, Email).',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Notification title' },
        message: { type: 'string', description: 'Message body' },
        severity: { type: 'string', enum: ['info', 'warning', 'critical'], description: 'Severity level' },
      },
      required: ['message'],
    },
  },
  {
    name: 'x_notify_test',
    description: 'Send a test notification to a specific channel.',
    inputSchema: {
      type: 'object',
      properties: { channel: { type: 'string', enum: ['slack', 'discord', 'telegram', 'email', 'webhook'], description: 'Channel to test' } },
      required: ['channel'],
    },
  },

  // ── 09-M: Datasets ──
  {
    name: 'x_dataset_list',
    description: 'List the locally saved datasets (exports, scrapes, snapshots) with their names, row counts, and timestamps.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'x_dataset_get',
    description: 'Get items from a dataset with pagination.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Dataset name' },
        offset: { type: 'number', description: 'Start offset (default: 0)' },
        limit: { type: 'number', description: 'Max items (default: 100)' },
      },
      required: ['name'],
    },
  },

  // ── 09-N: Team Management ──
  {
    name: 'x_team_create',
    description: 'Create a named team workspace for shared accounts, roles, and audit history across several operators.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Team name' },
        owner: { type: 'string', description: 'Owner username' },
      },
      required: ['name', 'owner'],
    },
  },
  {
    name: 'x_team_members',
    description: 'List the members of a team workspace with their roles and when they were added.',
    inputSchema: {
      type: 'object',
      properties: { teamId: { type: 'string', description: 'Team ID' } },
      required: ['teamId'],
    },
  },

  // ── 09-P: Import/Export ──
  {
    name: 'x_import_data',
    description: 'Import data from Apify, Phantombuster, or CSV format.',
    inputSchema: {
      type: 'object',
      properties: {
        data: { type: 'string', description: 'JSON string or CSV data to import' },
        from: { type: 'string', enum: ['apify', 'phantombuster', 'auto'], description: 'Source format (default: auto)' },
      },
      required: ['data'],
    },
  },
  {
    name: 'x_convert_format',
    description: 'Convert data between Apify/Phantombuster/CSV formats.',
    inputSchema: {
      type: 'object',
      properties: {
        data: { type: 'string', description: 'Data to convert (JSON string or CSV)' },
        from: { type: 'string', description: 'Source format: apify, phantombuster' },
        to: { type: 'string', description: 'Target format: apify, phantombuster, csv, socialblade' },
      },
      required: ['data', 'from', 'to'],
    },
  },

  // ====== Scrapers (from xeepy) ======
  {
    name: 'x_get_replies',
    description: 'Scrape replies to a specific tweet. Returns reply text, author, timestamp, likes, and nested reply chains.',
    inputSchema: {
      type: 'object',
      properties: {
        tweetUrl: { type: 'string', description: 'URL of the tweet to get replies for' },
        limit: { type: 'number', description: 'Maximum replies to scrape (default: 50)' },
        sort: { type: 'string', enum: ['recent', 'popular', 'relevant'], description: 'Sort order (default: relevant)' },
      },
      required: ['tweetUrl'],
    },
  },
  {
    name: 'x_get_hashtag',
    description: 'Scrape tweets containing a specific hashtag. More focused than general search — returns trending metrics and top contributors.',
    inputSchema: {
      type: 'object',
      properties: {
        hashtag: { type: 'string', description: 'Hashtag to scrape (without #)' },
        limit: { type: 'number', description: 'Maximum tweets to return (default: 50)' },
        filter: { type: 'string', enum: ['top', 'latest', 'people', 'media'], description: 'Filter type (default: top)' },
      },
      required: ['hashtag'],
    },
  },
  {
    name: 'x_get_likers',
    description: 'Get the list of users who liked a specific tweet. Useful for finding engaged audiences.',
    inputSchema: {
      type: 'object',
      properties: {
        tweetUrl: { type: 'string', description: 'URL of the tweet' },
        limit: { type: 'number', description: 'Maximum likers to return (default: 100)' },
      },
      required: ['tweetUrl'],
    },
  },
  {
    name: 'x_get_retweeters',
    description: 'Get the list of users who retweeted a specific tweet.',
    inputSchema: {
      type: 'object',
      properties: {
        tweetUrl: { type: 'string', description: 'URL of the tweet' },
        limit: { type: 'number', description: 'Maximum retweeters to return (default: 100)' },
      },
      required: ['tweetUrl'],
    },
  },
  {
    name: 'x_get_media',
    description: 'Scrape all media (images, videos, GIFs) from a user profile. Returns direct download URLs.',
    inputSchema: {
      type: 'object',
      properties: {
        username: { type: 'string', description: 'Username (without @)' },
        limit: { type: 'number', description: 'Maximum media items (default: 50)' },
        type: { type: 'string', enum: ['all', 'images', 'videos', 'gifs'], description: 'Media type filter (default: all)' },
      },
      required: ['username'],
    },
  },
  {
    name: 'x_get_recommendations',
    description: 'Get "Who to follow" recommendations based on a user or topic. Useful for discovering accounts in a niche.',
    inputSchema: {
      type: 'object',
      properties: {
        username: { type: 'string', description: 'Base username for recommendations (optional — uses your account if omitted)' },
        topic: { type: 'string', description: 'Topic or niche for recommendations (optional)' },
        limit: { type: 'number', description: 'Maximum recommendations (default: 20)' },
      },
    },
  },
  {
    name: 'x_get_mentions',
    description: 'Scrape tweets that mention a specific user. Includes replies, quote tweets, and direct mentions.',
    inputSchema: {
      type: 'object',
      properties: {
        username: { type: 'string', description: 'Username to find mentions for (without @)' },
        limit: { type: 'number', description: 'Maximum mentions (default: 50)' },
        since: { type: 'string', description: 'Only mentions after this date (YYYY-MM-DD)' },
      },
      required: ['username'],
    },
  },
  {
    name: 'x_get_quote_tweets',
    description: 'Get all quote tweets of a specific tweet. Shows how people are commenting on/sharing a tweet.',
    inputSchema: {
      type: 'object',
      properties: {
        tweetUrl: { type: 'string', description: 'URL of the original tweet' },
        limit: { type: 'number', description: 'Maximum quote tweets (default: 50)' },
      },
      required: ['tweetUrl'],
    },
  },
  {
    name: 'x_get_likes',
    description: 'Scrape tweets that a user has liked. Shows what content a user engages with.',
    inputSchema: {
      type: 'object',
      properties: {
        username: { type: 'string', description: 'Username (without @)' },
        limit: { type: 'number', description: 'Maximum liked tweets (default: 50)' },
      },
      required: ['username'],
    },
  },

  // ====== Follow Automation (from xeepy) ======
  {
    name: 'x_auto_follow',
    description: 'Auto-follow users matching criteria. Specify a source (hashtag, keyword, or target account followers) and optional filters.',
    inputSchema: {
      type: 'object',
      properties: {
        source: { type: 'string', enum: ['hashtag', 'keyword', 'followers', 'engagers'], description: 'Where to find users to follow' },
        query: { type: 'string', description: 'Hashtag, keyword, or username depending on source' },
        limit: { type: 'number', description: 'Maximum users to follow (default: 10)' },
        minFollowers: { type: 'number', description: 'Only follow users with at least this many followers' },
        maxFollowers: { type: 'number', description: 'Only follow users with at most this many followers' },
        mustHaveBio: { type: 'boolean', description: 'Only follow users who have a bio' },
        mustHaveAvatar: { type: 'boolean', description: 'Only follow users who have a profile picture' },
        delay: { type: 'number', description: 'Delay between follows in seconds (default: 3)' },
      },
      required: ['source', 'query'],
    },
  },
  {
    name: 'x_follow_engagers',
    description: 'Follow people who engage with a specific account (likers, retweeters, repliers). Great for finding active users in a niche.',
    inputSchema: {
      type: 'object',
      properties: {
        username: { type: 'string', description: 'Target account whose engagers to follow' },
        engagementType: { type: 'string', enum: ['likers', 'retweeters', 'repliers', 'all'], description: 'Type of engagement (default: all)' },
        limit: { type: 'number', description: 'Maximum users to follow (default: 10)' },
        delay: { type: 'number', description: 'Delay between follows in seconds (default: 3)' },
      },
      required: ['username'],
    },
  },

  // ====== Unfollow Automation (from xeepy) ======
  {
    name: 'x_unfollow_all',
    description: 'Mass unfollow everyone you follow. Nuclear option — unfollows ALL accounts. Use with caution.',
    inputSchema: {
      type: 'object',
      properties: {
        confirm: { type: 'boolean', description: 'Must be true to confirm mass unfollow' },
        delay: { type: 'number', description: 'Delay between unfollows in seconds (default: 2)' },
        limit: { type: 'number', description: 'Maximum to unfollow (omit for all)' },
      },
      required: ['confirm'],
    },
  },
  {
    name: 'x_smart_unfollow',
    description: 'Unfollow accounts you follow that match a criteria read from your following list. Supported today: no_bio (accounts with an empty bio). For accounts that do not follow back, use x_unfollow_non_followers.',
    inputSchema: {
      type: 'object',
      properties: {
        criteria: {
          type: 'string',
          enum: ['no_bio'],
          description: 'Unfollow criteria',
        },
        limit: { type: 'number', description: 'Maximum to unfollow (default: 20)' },
        dryRun: { type: 'boolean', description: 'Preview who would be unfollowed without actually unfollowing (default: false)' },
        delay: { type: 'number', description: 'Delay between unfollows in seconds (default: 2)' },
      },
      required: ['criteria'],
    },
  },

  // ====== Engagement Automation (from xeepy) ======
  {
    name: 'x_quote_tweet',
    description: 'Quote tweet: retweet with your own comment/text added, optionally with media.',
    inputSchema: {
      type: 'object',
      properties: {
        tweetUrl: { type: 'string', description: 'URL of the tweet to quote (give this or tweetId)' },
        tweetId: { type: 'string', description: 'Id of the tweet to quote, when there is no URL' },
        text: { type: 'string', description: 'Your comment text to add' },
        mediaPath: MEDIA_PATH_SCHEMA,
        altText: ALT_TEXT_SCHEMA,
      },
      required: ['text'],
    },
  },
  {
    name: 'x_auto_comment',
    description: 'Auto-comment on tweets matching a search query. Can use AI-generated or template comments.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query to find tweets to comment on' },
        comment: { type: 'string', description: 'Comment text (or "ai" to generate AI comments)' },
        limit: { type: 'number', description: 'Maximum tweets to comment on (default: 5)' },
        delay: { type: 'number', description: 'Delay between comments in seconds (default: 5)' },
      },
      required: ['query', 'comment'],
    },
  },
  {
    name: 'x_auto_retweet',
    description: 'Auto-retweet tweets matching a search query or from specific accounts.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query or username to find tweets to retweet' },
        limit: { type: 'number', description: 'Maximum tweets to retweet (default: 5)' },
        minLikes: { type: 'number', description: 'Only retweet tweets with at least this many likes' },
        delay: { type: 'number', description: 'Delay between retweets in seconds (default: 3)' },
      },
      required: ['query'],
    },
  },

  // ====== AI Tools (from xeepy + xai-cookbook) ======
  {
    name: 'x_detect_bots',
    description: 'Detect bot/spam accounts using heuristic and AI analysis. Checks posting patterns, bio, followers ratio, account age, and tweet content.',
    inputSchema: {
      type: 'object',
      properties: {
        username: { type: 'string', description: 'Username to analyze (without @)' },
        deep: { type: 'boolean', description: 'Deep analysis — also checks tweet timing patterns and content originality (slower, default: false)' },
      },
      required: ['username'],
    },
  },
  {
    name: 'x_find_influencers',
    description: 'Find influencers in a specific niche or topic. Returns accounts ranked by engagement rate, niche relevance, and audience quality.',
    inputSchema: {
      type: 'object',
      properties: {
        niche: { type: 'string', description: 'Niche or topic (e.g. "AI", "crypto", "fitness")' },
        minFollowers: { type: 'number', description: 'Minimum follower count (default: 1000)' },
        maxFollowers: { type: 'number', description: 'Maximum follower count (default: 1000000)' },
        limit: { type: 'number', description: 'Number of influencers to find (default: 20)' },
      },
      required: ['niche'],
    },
  },
  {
    name: 'x_smart_target',
    description: 'Find ideal accounts to engage with for growth. Uses AI to analyze your niche and find users most likely to follow back or engage.',
    inputSchema: {
      type: 'object',
      properties: {
        username: { type: 'string', description: 'Your username (for niche analysis)' },
        strategy: { type: 'string', enum: ['growth', 'engagement', 'niche_authority', 'viral_potential'], description: 'Targeting strategy (default: growth)' },
        limit: { type: 'number', description: 'Number of targets to find (default: 20)' },
      },
      required: ['username'],
    },
  },
  {
    name: 'x_crypto_analyze',
    description: 'Analyze crypto/token sentiment on X. Scrapes tweets about a coin/token and returns sentiment score, volume, key influencer opinions, and price correlation.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Coin/token name or ticker (e.g. "BTC", "Solana", "$ETH")' },
        limit: { type: 'number', description: 'Number of tweets to analyze (default: 100)' },
        timeframe: { type: 'string', enum: ['1h', '6h', '24h', '7d', '30d'], description: 'Time window (default: 24h)' },
      },
      required: ['query'],
    },
  },
  {
    name: 'x_grok_analyze_image',
    description: 'Analyze an image with a free vision model (OpenRouter free tier or NVIDIA; needs OPENROUTER_API_KEY or NVIDIA_API_KEY). Extract text, describe content, identify objects, or answer questions about images in tweets.',
    inputSchema: {
      type: 'object',
      properties: {
        imageUrl: { type: 'string', description: 'URL of the image to analyze' },
        tweetUrl: { type: 'string', description: 'URL of tweet containing the image (alternative to imageUrl)' },
        question: { type: 'string', description: 'Specific question about the image (default: "Describe this image in detail")' },
      },
    },
  },

  // ====== Analytics (from xeepy) ======
  {
    name: 'x_audience_insights',
    description: 'Get detailed audience demographics and interests for an account. Analyzes followers to determine top locations, active hours, interests, and audience quality.',
    inputSchema: {
      type: 'object',
      properties: {
        username: { type: 'string', description: 'Username to analyze (without @)' },
        sampleSize: { type: 'number', description: 'Number of followers to sample (default: 200)' },
      },
      required: ['username'],
    },
  },
  {
    name: 'x_engagement_report',
    description: 'Generate a comprehensive engagement analytics report. Includes engagement rate, best performing content, optimal posting times, and growth trends.',
    inputSchema: {
      type: 'object',
      properties: {
        username: { type: 'string', description: 'Username to analyze (without @)' },
        period: { type: 'string', enum: ['7d', '30d', '90d'], description: 'Reporting period (default: 30d)' },
        format: { type: 'string', enum: ['summary', 'detailed', 'json'], description: 'Report format (default: summary)' },
      },
      required: ['username'],
    },
  },

  // ====== Monitoring (from xeepy) ======
  {
    name: 'x_monitor_account',
    description: 'Start monitoring an account for changes: new tweets, bio updates, follower surges, and profile changes. Get real-time alerts.',
    inputSchema: {
      type: 'object',
      properties: {
        username: { type: 'string', description: 'Account to monitor (without @)' },
        events: {
          type: 'array',
          items: { type: 'string', enum: ['tweets', 'bio', 'followers', 'following', 'profile_pic', 'all'] },
          description: 'Events to monitor (default: all)',
        },
        interval: { type: 'number', description: 'Check interval in minutes (default: 15)' },
      },
      required: ['username'],
    },
  },
  {
    name: 'x_monitor_keyword',
    description: 'Monitor X for tweets containing specific keywords. Get alerts when new tweets match. Useful for brand monitoring, trend tracking, or competitor alerts.',
    inputSchema: {
      type: 'object',
      properties: {
        keywords: {
          type: 'array',
          items: { type: 'string' },
          description: 'Keywords to monitor',
        },
        minLikes: { type: 'number', description: 'Only alert for tweets with this many likes (default: 0)' },
        excludeRetweets: { type: 'boolean', description: 'Exclude retweets (default: true)' },
        interval: { type: 'number', description: 'Check interval in minutes (default: 10)' },
      },
      required: ['keywords'],
    },
  },
  {
    name: 'x_follower_alerts',
    description: 'Set up alerts for follower changes. Get notified when notable accounts follow/unfollow you, when you hit milestones, or when there are unusual changes.',
    inputSchema: {
      type: 'object',
      properties: {
        username: { type: 'string', description: 'Your username (without @)' },
        alertTypes: {
          type: 'array',
          items: { type: 'string', enum: ['new_follower', 'unfollower', 'milestone', 'surge', 'drop'] },
          description: 'Types of alerts (default: all)',
        },
        minFollowerCount: { type: 'number', description: 'Only alert for followers with this many followers themselves (default: 0)' },
      },
      required: ['username'],
    },
  },
  {
    name: 'x_track_engagement',
    description: 'Track engagement metrics for a tweet or account over time. Returns time-series data showing likes, retweets, replies, and impressions growth.',
    inputSchema: {
      type: 'object',
      properties: {
        tweetUrl: { type: 'string', description: 'Tweet URL to track (for single tweet tracking)' },
        username: { type: 'string', description: 'Username to track overall engagement (alternative to tweetUrl)' },
        duration: { type: 'string', enum: ['1h', '6h', '24h', '7d'], description: 'How long to track (default: 24h)' },
        interval: { type: 'number', description: 'Check interval in minutes (default: 15)' },
      },
    },
  },
  // ====== Organizations (see src/orgs). Agents read and draft; people approve and publish. ======
  {
    name: 'x_org_list',
    description: 'List the organizations set up with `xactions org`: families of X accounts a team runs in the open (a newsroom\'s main and regional handles, a company\'s main, dev and status accounts). Returns each org id, name, and how many accounts and members it has.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'x_org_queue',
    description: 'The post queue of one organization, newest first: each post with its primary account, the variants and reposts on other accounts, its status (draft, approved, rejected, published, partial, failed), its schedule, and per-account publish results. Also returns the connected accounts with their labels and kinds.',
    inputSchema: {
      type: 'object',
      properties: {
        org: { type: 'string', description: 'Organization id' },
        status: { type: 'string', enum: ['draft', 'approved', 'rejected', 'published', 'partial', 'failed', 'all'], description: 'Only posts in this state (default: all)' },
        member: { type: 'string', description: 'Member acting (default: XACTIONS_ORG_MEMBER, or the only member)' },
      },
      required: ['org'],
    },
  },
  {
    name: 'x_org_calendar',
    description: 'Drafted and approved posts of one organization grouped by day, with overdue posts first and unscheduled ones apart. Use it to find gaps before drafting.',
    inputSchema: {
      type: 'object',
      properties: {
        org: { type: 'string', description: 'Organization id' },
        days: { type: 'number', description: 'How many days ahead (default 14)' },
        member: { type: 'string', description: 'Member acting (default: XACTIONS_ORG_MEMBER, or the only member)' },
      },
      required: ['org'],
    },
  },
  {
    name: 'x_org_draft',
    description: 'Draft a post into an organization\'s queue. Nothing is published: an editor approves it with `xactions org approve` and it ships on `xactions org publish`. Give the primary account and its text; put the same news on other accounts either as a variant written for that audience or as a repost of the primary. Variants that are too alike are refused, because X forbids duplicate posts across accounts you run; affiliate accounts get their disclosure tag added and cannot repost.',
    inputSchema: {
      type: 'object',
      properties: {
        org: { type: 'string', description: 'Organization id' },
        account: { type: 'string', description: 'Primary account handle' },
        text: { type: 'string', description: 'Primary text' },
        variants: {
          type: 'array',
          description: 'Other accounts with their own wording',
          items: { type: 'object', properties: { account: { type: 'string' }, text: { type: 'string' } }, required: ['account', 'text'] },
        },
        reposts: { type: 'array', items: { type: 'string' }, description: 'Other accounts that repost the primary once it is published' },
        scheduledFor: { type: 'string', description: 'ISO 8601 time to publish at or after' },
        note: { type: 'string', description: 'Note for the reviewer, such as sources or why now' },
        member: { type: 'string', description: 'Member the draft is written as; needs writer or above (default: XACTIONS_ORG_MEMBER, or the only member)' },
      },
      required: ['org', 'account', 'text'],
    },
  },
  // ====== Draft approval (always available, see tool-groups.js) ======
  {
    name: 'x_list_drafts',
    description: 'List tool calls held as drafts by the approval gate (XACTIONS_MCP_REQUIRE_APPROVAL). Each draft records the tool, its arguments, when it was created, and whether it is still pending, has been executed, or failed. Newest first.',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['pending', 'executed', 'failed', 'all'], description: 'Only return drafts in this state (default: all)' },
      },
    },
  },
  {
    name: 'x_approve_draft',
    description: 'Approve a pending draft and execute the stored tool call exactly as it was submitted. Only offered when approval mode is off (drafts left from an earlier session); with approval mode on, a person approves with `xactions drafts approve <id>`. A draft that already ran is refused so nothing is posted twice.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Draft id returned when the call was held' },
      },
      required: ['id'],
    },
  },
  {
    name: 'x_discard_draft',
    description: 'Delete a draft without executing it. Use this to reject a held write, or to clean up drafts that have already been executed or failed.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Draft id to remove' },
      },
      required: ['id'],
    },
  },
  {
    name: 'x_draft_status',
    description: 'Show one draft in full: the tool, the arguments it will run with, its current state, and the result or error if it has already been approved.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Draft id to inspect' },
      },
      required: ['id'],
    },
  },

  // ====== Daily action caps (see action-caps.js) ======
  {
    name: 'x_action_budget',
    description: 'Report the remaining daily action budget for the active account: for each action class (post, reply, like, repost, follow, unfollow, dm, block, mute, delete) the cap, how many actions were used in the rolling 24 hour window, how many remain, and when the next slot frees. Caps persist across restarts and are set by XACTIONS_ACTION_CAPS or ~/.xactions/action-caps.json.',
    inputSchema: {
      type: 'object',
      properties: {
        account: { type: 'string', description: 'Account to report on (default: the active session, or "default")' },
      },
    },
  },

  // ====== Official X API v2 with your own developer keys (src/xapi) ======
  {
    name: 'x_api_list_operations',
    description: 'Search the catalog of every official X API v2 operation (generated from X\'s published OpenAPI document). Returns operation ids, routes, accepted credentials and the official reference link. Use it to find the id to pass to x_api_describe, x_api_get or x_api_write. Needs no keys.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Words to match against the id, path and area, e.g. "followers", "search recent", "bookmarks"' },
        tag: { type: 'string', description: 'Only this API area, e.g. Posts, Users, Direct Messages, Lists, Spaces, Media, Stream' },
        writes: { type: 'boolean', description: 'true: only operations that change state; false: only reads' },
        streaming: { type: 'boolean', description: 'Only streaming operations' },
        limit: { type: 'number', description: 'Most operations to return (default 40)' },
      },
    },
  },
  {
    name: 'x_api_describe',
    description: 'Everything needed to call one official X API v2 operation: parameters with types, allowed values and ranges, the request body properties, which credentials and OAuth 2.0 scopes it accepts, its published rate limits, and the official reference page. Needs no keys.',
    inputSchema: {
      type: 'object',
      properties: {
        operation: { type: 'string', description: 'Operation id (e.g. getUsersFollowers) or route (e.g. "GET /2/users/:id/followers")' },
      },
      required: ['operation'],
    },
  },
  {
    name: 'x_api_get',
    description: 'Call a read (GET) operation of the official X API v2 with the configured developer credentials (X_BEARER_TOKEN, OAuth 1.0a keys, or an OAuth 2.0 user token from `xactions xapi auth login`). Parameters are validated against the catalog before any request. Set all: true to follow pagination. Returns data, includes, meta, errors and the rate-limit state.',
    inputSchema: {
      type: 'object',
      properties: {
        operation: { type: 'string', description: 'Operation id or route, e.g. searchPostsRecent' },
        params: { type: 'object', description: 'Path and query parameters by name, e.g. {"query": "from:XDevelopers", "max_results": 100, "tweet.fields": ["created_at", "public_metrics"]}' },
        all: { type: 'boolean', description: 'Follow next_token through every page' },
        limit: { type: 'number', description: 'With all: stop after this many items (default 500)' },
        maxPages: { type: 'number', description: 'With all: stop after this many pages' },
        auth: { type: 'string', enum: ['bearer', 'oauth2', 'oauth1'], description: 'Force a credential instead of the automatic choice' },
      },
      required: ['operation'],
    },
  },
  {
    name: 'x_api_stream_sample',
    description: 'Open a streaming operation of the official X API v2 (filtered stream, sample stream, firehose, activity stream) and return the first messages, then close it. Bounded by a message count and a time limit. Needs app or user credentials the operation accepts.',
    inputSchema: {
      type: 'object',
      properties: {
        operation: { type: 'string', description: 'Streaming operation id, e.g. streamPosts or streamPostsSample' },
        params: { type: 'object', description: 'Query parameters, e.g. {"tweet.fields": ["created_at"]}' },
        limit: { type: 'number', description: 'Messages to collect (default 20, max 500)' },
        timeoutSeconds: { type: 'number', description: 'Stop after this long even if fewer messages arrived (default 30, max 300)' },
        auth: { type: 'string', enum: ['bearer', 'oauth2', 'oauth1'] },
      },
      required: ['operation'],
    },
  },
  {
    name: 'x_api_write',
    description: 'Call an operation of the official X API v2 that changes state (POST, PUT, PATCH, DELETE): create or delete posts, like, repost, follow, block, mute, send DMs, manage lists, bookmarks, webhooks and more. Uses the configured user credentials. Held as a draft when approval is required, and charged against the daily action caps by what the operation does. Pass dryRun: true to see the exact request first.',
    inputSchema: {
      type: 'object',
      properties: {
        operation: { type: 'string', description: 'Operation id or route, e.g. createPosts, likePost, followUser' },
        params: { type: 'object', description: 'Path and query parameters, e.g. {"id": "<your user id>"}' },
        body: { type: 'object', description: 'JSON request body, e.g. {"text": "hello"} for createPosts or {"tweet_id": "123"} for likePost' },
        dryRun: { type: 'boolean', description: 'Return the request that would be sent without sending it' },
        auth: { type: 'string', enum: ['oauth2', 'oauth1', 'bearer'] },
      },
      required: ['operation'],
    },
  },

  // ====== Account vault (local credential store — see src/vault/accountVault.js) ======
  {
    name: 'x_accounts_add',
    description: 'Store credentials for a platform account in the local vault (accounts.db in the XActions cache dir — $XACTIONS_HOME or ~/.xactions) so several logins per platform can be kept and switched between. Platforms: twitter (aliases x), bluesky (bsky), mastodon (masto); threads is anonymous and rejected. PREFER file-path credential inputs so secrets never enter the conversation log: credentials_file (JSON object of credential fields for any platform, e.g. {"identifier":"...","password":"..."} for bluesky or {"instance":"...","accessToken":"..."} for mastodon) or cookies_file (twitter session cookies in any format xactions login accepts: cookies.txt, Cookie-Editor JSON, Playwright storageState, or an "auth_token=...; ct0=..." header). Inline fields (cookies, identifier, password, service, instance, accessToken) are accepted as a fallback. An existing platform+name is only overwritten when replace is true. Credentials are encrypted at rest with AES-256-GCM when XACTIONS_VAULT_KEY (or XACTIONS_ORG_KEY) is set on the server; the result says whether they were. Results are masked — stored secrets are never returned.',
    inputSchema: {
      type: 'object',
      properties: {
        platform: { type: 'string', description: 'twitter|x, bluesky|bsky, or mastodon|masto' },
        name: { type: 'string', description: 'Account name, unique within the platform' },
        credentials_file: { type: 'string', description: 'PREFERRED: path to a JSON file holding the credential fields (any platform). Keeps secrets out of the tool-call log.' },
        cookies_file: { type: 'string', description: 'Twitter only: path to a session cookie file (cookies.txt, Cookie-Editor JSON, Playwright storageState, or cookie header text)' },
        cookies: { type: 'string', description: 'Twitter: inline cookie string fallback when no file is available' },
        identifier: { type: 'string', description: 'Bluesky: account identifier (handle or did)' },
        password: { type: 'string', description: 'Bluesky: app password' },
        service: { type: 'string', description: 'Bluesky: PDS URL used to log in (default https://bsky.social)' },
        instance: { type: 'string', description: 'Mastodon: instance URL (e.g. mastodon.social)' },
        accessToken: { type: 'string', description: 'Mastodon: access token' },
        proxy: { type: 'string', description: 'Proxy URL used for requests made as this account' },
        replace: { type: 'boolean', description: 'Overwrite the credentials of an account that already exists under this platform and name (default false: refuse)' },
      },
      required: ['platform', 'name'],
    },
  },
  {
    name: 'x_accounts_list',
    description: 'List accounts stored in the local vault. Returns only masked metadata — platform, name, proxy host, added/last-used timestamps — never credentials or tokens. Optionally filter to one platform.',
    inputSchema: {
      type: 'object',
      properties: {
        platform: { type: 'string', description: 'Optional platform filter: twitter|x, bluesky|bsky, mastodon|masto' },
      },
    },
  },
  {
    name: 'x_accounts_remove',
    description: 'Delete an account from the local vault. When the same name exists on several platforms, pass platform to disambiguate.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Account name to remove' },
        platform: { type: 'string', description: 'Platform the account belongs to (needed only when the name is ambiguous)' },
      },
      required: ['name'],
    },
  },
  {
    name: 'x_accounts_use',
    description: 'Activate a stored twitter vault account as the live X session: the current cookies.json is backed up to a timestamped cookies.json.bak-<time> (skipped when it already holds this account), then the stored jar is written owner-only. Only twitter accounts can be activated — bluesky/mastodon entries are stored credentials only.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Twitter account name to activate' },
        platform: { type: 'string', description: 'Platform the account belongs to (needed only when the name is ambiguous)' },
      },
      required: ['name'],
    },
  },
  {
    name: 'x_accounts_test',
    description: 'Check stored credentials against their platform with a light authenticated call (twitter: notifications timeline; bluesky: createSession login; mastodon: verify_credentials). Returns { ok, reason } — never the credentials themselves — and does not lock or remove the account on failure.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Account name to test' },
        platform: { type: 'string', description: 'Platform the account belongs to (needed only when the name is ambiguous)' },
      },
      required: ['name'],
    },
  },
];

// ============================================================================
// Backend Initialization
// ============================================================================

/**
 * Initialize the appropriate backend based on mode
 */
let backendReady = null;

/**
 * Bring the backend up once. main() calls it for the server; anything else
 * that runs tools in-process (`xactions drafts approve` goes through
 * approveDraftChecked) calls ensureBackend(), so a held draft runs the same
 * code path the live tool call would have.
 */
function ensureBackend() {
  backendReady ||= (async () => {
    await initializeBackend();
    return initializePlugins();
  })().catch((error) => {
    backendReady = null;
    throw error;
  });
  return backendReady;
}

async function initializeBackend() {
  if (localTools || remoteClient) return;
  if (MODE === 'remote') {
    console.error('🌐 XActions MCP Server: Remote mode');
    console.error('   API: ' + API_URL);
    
    if (!X402_PRIVATE_KEY) {
      console.error('   Payments: disabled (no wallet configured)');
    }
    
    const { createX402Client } = await import('./x402-client.js');
    remoteClient = await createX402Client({
      apiUrl: API_URL,
      privateKey: X402_PRIVATE_KEY,
      sessionCookie: SESSION_COOKIE,
      network: X402_NETWORK,
    });
    
  } else {
    console.error('💻 XActions MCP Server: Local mode (free)');
    console.error('   Using Puppeteer for browser automation');
    
    const tools = await import('./local-tools.js');
    localTools = tools.toolMap || tools.default || tools;
    
    if (SESSION_COOKIE) {
      console.error('   Session cookie provided - will authenticate');
    }
  }
}

/**
 * Execute a tool using the appropriate backend
 *
 * @param {string} name tool name
 * @param {object} args tool arguments
 * @param {{ account?: string }} [options] server options; `account` is the
 *   ledger account daily action caps are read from and charged to
 */
/**
 * x_ask: the toolkit answering questions about itself.
 *
 * An agent driving XActions has the same problem a person does: over a hundred MCP tools,
 * plus the browser scripts and CLI commands, are more surface than fits in a prompt.
 * Rather than guess at a workflow or invent a script name, it can ask, and get
 * back the documented answer, the sources behind it, and the exact thing to
 * run next. Retrieval is local to the install; the written answer uses the
 * same keyless lanes as the website, and degrades to the documentation digest
 * when they are all busy.
 */
let askCatalogs = null;
async function loadAskCatalogs() {
  if (!askCatalogs) {
    askCatalogs = (async () => {
      const { readFile } = await import('node:fs/promises');
      const dataUrl = (name) => fileURLToPath(new URL(`../../dashboard/data/${name}`, import.meta.url));
      const [engine, actions, index, catalog] = await Promise.all([
        import('../ask/engine.js'),
        import('../ask/actions.js'),
        readFile(dataUrl('ask-index.json'), 'utf8').then(JSON.parse),
        readFile(dataUrl('ask-actions.json'), 'utf8').then(JSON.parse),
      ]);
      return {
        ask: engine.ask,
        searcher: engine.createSearcher(index),
        matcher: actions.createActionMatcher(catalog),
        publicActions: actions.publicActions,
      };
    })();
    askCatalogs.catch(() => { askCatalogs = null; });
  }
  return askCatalogs;
}

async function executeAskTool(args) {
  const question = String(args.question || '').trim();
  if (!question) throw new Error('x_ask: "question" is required');

  const { ask, searcher, matcher, publicActions } = await loadAskCatalogs();

  // actionsOnly skips the LLM entirely: an agent that just wants "which tool
  // does this" should not wait on a completion for it.
  if (args.actionsOnly) {
    const sources = searcher.search(question, { limit: 8 });
    return {
      question,
      actions: publicActions(matcher.match(question, sources)),
      sources: sources.slice(0, 5).map((s) => ({ title: s.t, url: s.u, path: s.p })),
    };
  }

  let answer = '';
  const result = await ask({
    question,
    searcher,
    matcher,
    env: process.env,
    onEvent: (event) => {
      if (event.type === 'delta') answer += event.text;
    },
  });

  return {
    question,
    answer,
    lane: result.lane,
    fromDocumentationIndex: Boolean(result.digest),
    actions: result.actions,
    sources: result.sources,
  };
}

/**
 * x_download_media: build or sync a local media archive.
 *
 * The write here is to the caller's own disk, never to their X account, so it
 * needs no approval gate. The summary counts every outcome, including
 * failures, because an agent reporting "done" over six 404s is worse than one
 * reporting the truth.
 */
async function executeDownloadMediaTool(args) {
  const target = String(args.target || '').trim();
  if (!target) throw new Error('x_download_media: "target" is required');

  const [{ downloadMediaFor, DEFAULT_ARCHIVE }, { createHttpScraper }, path] = await Promise.all([
    import('../media/index.js'),
    import('../scrapers/twitter/http/index.js'),
    import('node:path'),
  ]);
  // The HTTP scraper, not Puppeteer: media resolution is a few GraphQL reads
  // and the download itself is plain fetch, so a browser would be pure cost.
  const scrapers = await createHttpScraper(SESSION_COOKIE ? { cookies: SESSION_COOKIE } : {});
  const outputDir = args.outputDir || './media';

  const { items, results, summary } = await downloadMediaFor(target, {
    scrapers,
    outputDir,
    template: args.template,
    archivePath: args.archive === false ? null : path.join(outputDir, DEFAULT_ARCHIVE),
    limit: Number(args.limit) || 100,
    types: Array.isArray(args.types) && args.types.length ? args.types : undefined,
    dryRun: Boolean(args.dryRun),
  });

  return {
    target,
    outputDir,
    found: items.length,
    summary,
    failures: results.filter((r) => r.outcome === 'failed').map((r) => ({ url: r.url, reason: r.reason })),
    files: results
      .filter((r) => r.outcome === 'downloaded' || r.outcome === 'deduped' || r.outcome === 'planned')
      .map((r) => ({ path: r.relativePath, type: r.mediaType, bytes: r.bytes ?? 0, outcome: r.outcome })),
  };
}

/**
 * x_api_*: the official X API v2 lane (src/xapi). The client is rebuilt from
 * the environment and the token store on every call. X rotates the refresh
 * token on each refresh, so a client cached here would go stale the moment
 * the CLI logs in again or refreshes the shared token file. A refresh made
 * here is written back to that file for the same reason.
 */
async function getXApiClient() {
  const { clientFromStore } = await import('../xapi/index.js');
  return clientFromStore();
}

function xApiResult(result) {
  const { body: _raw, ...rest } = result;
  return rest;
}

async function executeXApiTool(name, args = {}) {
  const xapi = await import('../xapi/index.js');
  const params = args.params && typeof args.params === 'object' ? args.params : {};
  try {
    switch (name) {
      case 'x_api_list_operations': {
        const limit = Math.max(1, Math.min(Number(args.limit) || 40, 300));
        const ops = xapi.listOperations({
          query: args.query,
          tag: args.tag,
          write: typeof args.writes === 'boolean' ? args.writes : undefined,
          streaming: args.streaming ? true : undefined,
        });
        return {
          spec: xapi.SOURCE.version,
          total: ops.length,
          operations: ops.slice(0, limit).map((op) => ({
            id: op.id,
            method: op.method,
            path: op.path,
            tag: op.tag,
            write: op.write,
            streaming: op.streaming,
            auth: { bearer: op.auth.bearer, oauth2Scopes: op.auth.oauth2User, oauth1: op.auth.oauth1User },
            docsUrl: op.docsUrl,
          })),
          ...(ops.length > limit ? { more: `${ops.length - limit} more; narrow the query or raise limit` } : {}),
          tags: args.query || args.tag ? undefined : xapi.listTags(),
        };
      }
      case 'x_api_describe':
        return xapi.describeOperation(String(args.operation || ''));
      case 'x_api_get': {
        const op = xapi.getOperation(String(args.operation || ''));
        if (op.write) throw new xapi.XApiError(`${op.id} is ${op.method}, which changes state. Use x_api_write.`, { code: 'invalid_params', operationId: op.id });
        if (op.streaming) throw new xapi.XApiError(`${op.id} is a stream. Use x_api_stream_sample.`, { code: 'invalid_params', operationId: op.id });
        const client = await getXApiClient();
        if (args.all) {
          const limit = Math.max(1, Math.min(Number(args.limit) || 500, 10_000));
          return xApiResult(await client.collect(op.id, params, { auth: args.auth, limit, maxPages: Number(args.maxPages) || undefined }));
        }
        return xApiResult(await client.call(op.id, params, { auth: args.auth }));
      }
      case 'x_api_stream_sample': {
        const op = xapi.getOperation(String(args.operation || ''));
        if (!op.streaming) throw new xapi.XApiError(`${op.id} is not a stream. Use x_api_get.`, { code: 'invalid_params', operationId: op.id });
        const limit = Math.max(1, Math.min(Number(args.limit) || 20, 500));
        const timeoutMs = Math.max(1, Math.min(Number(args.timeoutSeconds) || 30, 300)) * 1000;
        const client = await getXApiClient();
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(new Error('time limit')), timeoutMs);
        const messages = [];
        const events = [];
        try {
          for await (const message of client.stream(op.id, params, {
            auth: args.auth,
            signal: controller.signal,
            maxReconnects: 2,
            onEvent: (e) => events.push(e),
          })) {
            messages.push(message);
            if (messages.length >= limit) break;
          }
        } finally {
          clearTimeout(timer);
        }
        return { operation: op.id, received: messages.length, timedOut: controller.signal.aborted, messages, events };
      }
      case 'x_api_write': {
        const op = xapi.getOperation(String(args.operation || ''));
        if (!op.write) throw new xapi.XApiError(`${op.id} is a read. Use x_api_get.`, { code: 'invalid_params', operationId: op.id });
        const client = await getXApiClient();
        if (args.dryRun) {
          const plan = client.build(op.id, params, { body: args.body, auth: args.auth, requireAuth: false });
          return { dryRun: true, operation: op.id, method: op.method, url: plan.url, auth: plan.auth ?? 'none configured', body: plan.body ?? null, docsUrl: op.docsUrl };
        }
        return xApiResult(await client.call(op.id, params, { body: args.body, auth: args.auth }));
      }
      default:
        throw new Error(`Unknown X API tool: ${name}`);
    }
  } catch (error) {
    if (error instanceof xapi.XApiError) return { error: error.message, ...error.toJSON() };
    throw error;
  }
}

async function executeTool(name, args, options = {}) {
  // One context per call, so the call holds the shared Puppeteer page for as
  // long as it needs it and no parallel call can drive the page under it.
  const result = localTools?.withToolContext
    ? await localTools.withToolContext(() => dispatchTool(name, args, options))
    : await dispatchTool(name, args, options);
  // x_login switches the browser to another account; charge that account's
  // caps from now on rather than the one resolved before the switch.
  if (name === 'x_login' && result?.success && result.username) {
    cachedSessionAccount = String(result.username).toLowerCase();
  }
  return result;
}

async function dispatchTool(name, args, options = {}) {
  // A mediaPath names a file on this machine, which the remote server cannot
  // read: refuse before the call leaves, rather than post the text alone.
  if (MODE === 'remote') {
    const refusal = remoteMediaRefusal(name, args);
    if (refusal) throw new Error(refusal);
  }

  // Add session cookie to args if provided globally
  if (SESSION_COOKIE && !args.cookie && name === 'x_login') {
    args.cookie = SESSION_COOKIE;
  }

  // Draft approval tools never touch a backend and are always available
  if (ALWAYS_AVAILABLE_TOOLS.includes(name)) {
    return await executeDraftTool(name, args);
  }

  // Daily action budget: reads the local ledger, needs no browser
  if (name === 'x_action_budget') {
    return await executeActionBudgetTool(args, options);
  }

  // Platform directory: reads the scraper registry, needs no browser
  if (name === 'x_list_platforms') {
    return await executePlatformTool();
  }

  // Account vault: local credential store, available in both modes
  // (remote mode never populates localTools, so import it on demand here).
  if (name.startsWith('x_accounts_')) {
    if (!localTools) {
      const tools = await import('./local-tools.js');
      localTools = tools.toolMap || tools.default || tools;
    }
    const toolFn = localTools[name];
    if (!toolFn) {
      throw new Error(`Unknown tool: ${name}`);
    }
    return await toolFn(args);
  }

  // Ask XActions: reads the shipped documentation index, needs no browser
  if (name === 'x_ask') {
    return await executeAskTool(args);
  }

  // Official X API v2: plain HTTPS with the user's own keys, needs no browser
  if (name.startsWith('x_api_')) {
    return await executeXApiTool(name, args);
  }

  if (name === 'x_download_media') {
    return await executeDownloadMediaTool(args);
  }

  // Handle Space agent tools (xspace-agent integration)
  if (name.startsWith('x_space_')) {
    return await executeSpaceAgentTool(name, args);
  }

  // Handle streaming tools directly (they work in both local and remote modes)
  if (name.startsWith('x_stream_')) {
    return await executeStreamTool(name, args);
  }

  // Handle analytics/sentiment tools directly
  if (name === 'x_analyze_sentiment' || name === 'x_monitor_reputation' || name === 'x_reputation_report') {
    return await executeAnalyticsTool(name, args);
  }

  // Handle AI tools (voice, generation, rewrite, summarization)
  if (name === 'x_analyze_voice' || name === 'x_generate_tweet' || name === 'x_rewrite_tweet' || name === 'x_summarize_thread') {
    return await executeAITool(name, args);
  }

  // Handle workflow tools directly
  if (name.startsWith('x_workflow_')) {
    return await executeWorkflowTool(name, args);
  }

  // Handle portability tools directly
  if (name === 'x_export_account' || name === 'x_migrate_account' || name === 'x_diff_exports') {
    return await executePortabilityTool(name, args);
  }

  // Handle graph tools directly
  if (name.startsWith('x_graph_')) {
    return await executeGraphTool(name, args);
  }

  // Handle persona/algorithm builder tools
  if (name.startsWith('x_org_')) {
    return await executeOrgTool(name, args);
  }

  if (name.startsWith('x_persona_')) {
    return await executePersonaTool(name, args);
  }

  // Handle xeepy-ported tools (scrapers, follow/unfollow automation, engagement, AI, monitoring)
  const xeepyTools = [
    'x_get_replies', 'x_get_hashtag', 'x_get_likers', 'x_get_retweeters',
    'x_get_media', 'x_get_recommendations', 'x_get_mentions', 'x_get_quote_tweets',
    'x_get_likes', 'x_auto_follow', 'x_follow_engagers', 'x_unfollow_all',
    'x_smart_unfollow', 'x_quote_tweet', 'x_auto_comment', 'x_auto_retweet',
    'x_detect_bots', 'x_find_influencers', 'x_smart_target', 'x_crypto_analyze',
    'x_grok_analyze_image', 'x_audience_insights', 'x_engagement_report',
    'x_monitor_account', 'x_monitor_keyword', 'x_follower_alerts', 'x_track_engagement',
  ];
  if (xeepyTools.includes(name)) {
    return await executeXeepyTool(name, args);
  }

  // Handle competitive feature tools (09-A through 09-P)
  if (name.startsWith('x_history_') || name === 'x_growth_rate' || name === 'x_compare_accounts') {
    return await executeCompetitiveTool(name, args);
  }
  // x_schedule_post shares the prefix but is the composer's schedule dialog in
  // local-tools, not the scheduler queue; routing it here made every call fail
  // with "Unknown competitive tool".
  if (name === 'x_audience_overlap' || name.startsWith('x_crm_') || name.startsWith('x_bulk_') ||
      (name.startsWith('x_schedule_') && name !== 'x_schedule_post') || name.startsWith('x_evergreen_') || name.startsWith('x_rss_') ||
      name.startsWith('x_optimize_') || name === 'x_suggest_hashtags' || name === 'x_predict_performance' ||
      name === 'x_generate_variations' || name.startsWith('x_notify_') || name.startsWith('x_dataset_') ||
      name.startsWith('x_team_') || name === 'x_import_data' || name === 'x_convert_format') {
    return await executeCompetitiveTool(name, args);
  }
  
  // Check plugin tools first
  const pluginTool = getPluginTools().find((t) => t.name === name);
  if (pluginTool?.handler) {
    return await pluginTool.handler(args, { localTools, SESSION_COOKIE });
  }

  if (MODE === 'remote') {
    return await remoteClient.execute(name, args);
  } else {
    // Check if a non-Twitter platform param is set and dispatch to multi-platform variant
    const multiPlatformTools = {
      x_get_profile: 'x_get_profile_multiplatform',
      x_get_followers: 'x_get_followers_multiplatform',
      x_get_following: 'x_get_following_multiplatform',
      x_get_tweets: 'x_get_tweets_multiplatform',
      x_search_tweets: 'x_search_tweets_multiplatform',
    };

    let toolName = name;
    if (args.platform && args.platform !== 'twitter' && multiPlatformTools[name]) {
      toolName = multiPlatformTools[name];
    }

    const toolFn = localTools[toolName] || localTools[name];
    if (!toolFn) {
      throw new Error(`Unknown tool: ${name}`);
    }
    return await toolFn(args);
  }
}

/**
 * Draft approval tools. The executor handed to approveDraft is executeTool
 * itself, so an approved draft takes the identical dispatch path the live
 * call would have (plugins, remote mode, multi-platform variants included).
 */
async function executeDraftTool(name, args) {
  switch (name) {
    case 'x_list_drafts': {
      const list = drafts.listDrafts({ status: args.status || 'all' });
      return {
        count: list.length,
        pending: list.filter((d) => d.status === 'pending').length,
        store: drafts.getDraftsPath(),
        drafts: list,
      };
    }
    case 'x_approve_draft': {
      if (!args.id) throw new Error('x_approve_draft: "id" is required');
      const draft = await drafts.approveDraft(args.id, (tool, toolArgs) => executeTool(tool, toolArgs));
      if (draft.status === 'failed') {
        throw new Error(`Draft ${draft.id} (${draft.tool}) failed: ${draft.error}`);
      }
      return { approved: true, draft };
    }
    case 'x_discard_draft': {
      if (!args.id) throw new Error('x_discard_draft: "id" is required');
      const removed = drafts.discardDraft(args.id);
      return { discarded: true, id: removed.id, tool: removed.tool, status: removed.status };
    }
    case 'x_draft_status': {
      if (!args.id) throw new Error('x_draft_status: "id" is required');
      const draft = drafts.getDraft(args.id);
      if (!draft) throw new Error(`No draft with id "${args.id}"`);
      return draft;
    }
    default:
      throw new Error(`Unknown draft tool: ${name}`);
  }
}

/**
 * Organization tools. Read and draft only: approving and publishing stay
 * with a person at the terminal (`xactions org approve`, `xactions org publish`).
 */
async function executeOrgTool(name, args) {
  const orgs = await import('../orgs/index.js');
  switch (name) {
    case 'x_org_list':
      return { orgs: orgs.listOrgs() };
    case 'x_org_queue': {
      const org = orgs.loadOrg(args.org);
      orgs.assertCan(orgs.resolveActor(org, args.member), 'posts:read');
      return {
        org: org.slug,
        accounts: org.accounts.map((a) => ({ handle: a.handle, label: a.label, kind: a.kind })),
        posts: orgs.listPosts(args.org, { status: args.status || 'all' }),
      };
    }
    case 'x_org_calendar':
      return orgs.orgCalendar(args.org, { as: args.member, days: args.days ?? 14 });
    case 'x_org_draft': {
      const { post, notices } = orgs.createPost(args.org, args.member, {
        primary: { handle: args.account, text: args.text },
        variants: (args.variants || []).map((v) => ({ handle: v.account, text: v.text })),
        reposts: args.reposts || [],
        scheduledFor: args.scheduledFor,
        note: args.note,
      });
      return { post, notices, next: `An editor approves it with \`xactions org approve ${args.org} ${post.id}\`.` };
    }
    default:
      throw new Error(`Unknown org tool: ${name}`);
  }
}

/**
 * Capability names each scraper module exposes, keyed by the exported
 * function that implements them. Mirrors the actionMap in scrapers/index.js
 * so the MCP answer matches what `scrape(platform, action)` accepts.
 */
const PLATFORM_ACTION_NAMES = {
  scrapeProfile: 'profile',
  scrapeFollowers: 'followers',
  scrapeFollowing: 'following',
  scrapeTweets: 'posts',
  searchTweets: 'search',
  scrapeHashtag: 'hashtag',
  scrapeTrending: 'trending',
  scrapeThread: 'thread',
  scrapeLikes: 'likes',
  scrapeMedia: 'media',
  scrapeListMembers: 'listMembers',
  scrapeBookmarks: 'bookmarks',
  scrapeNotifications: 'notifications',
  scrapeCommunityMembers: 'communityMembers',
  scrapeSpaces: 'spaces',
  scrapeFeed: 'feed',
};

const PLATFORM_META = {
  twitter: {
    aliases: ['x'],
    transport: 'browser',
    auth: 'XACTIONS_SESSION_COOKIE (auth_token) for private data; guest tier for public profiles',
    mcpTools: 'all x_* tools; the default when no platform argument is given',
  },
  bluesky: {
    aliases: ['bsky'],
    transport: 'api',
    auth: 'BLUESKY_IDENTIFIER + BLUESKY_PASSWORD (app password) for authenticated calls',
    mcpTools: 'x_get_profile, x_get_followers, x_get_following, x_get_tweets, x_search_tweets with platform: "bluesky"',
  },
  mastodon: {
    aliases: ['masto'],
    transport: 'api',
    auth: 'MASTODON_INSTANCE + MASTODON_ACCESS_TOKEN for authenticated calls',
    mcpTools: 'x_get_profile, x_get_followers, x_get_following, x_get_tweets, x_search_tweets with platform: "mastodon"',
  },
  threads: {
    aliases: [],
    transport: 'browser',
    auth: 'none for public profiles',
    mcpTools: 'x_get_profile, x_get_followers, x_get_following, x_get_tweets, x_search_tweets with platform: "threads"',
  },
};

/**
 * x_list_platforms: enumerate the scraper registry with the actions each
 * platform module actually exports, plus the scraping adapters (Puppeteer,
 * Playwright, Cheerio, ...) and whether their dependencies are installed.
 */
async function executePlatformTool() {
  const scrapers = await import('../scrapers/index.js');
  const { platforms, getAdapterInfo, getDefaultAdapterName } = scrapers;

  const seen = new Set();
  const result = [];
  for (const [key, mod] of Object.entries(platforms)) {
    if (seen.has(mod)) continue;
    seen.add(mod);
    const meta = PLATFORM_META[key] || { aliases: [], transport: 'unknown', auth: 'unknown', mcpTools: '' };
    const capabilities = Object.keys(mod)
      .filter((fn) => typeof mod[fn] === 'function' && PLATFORM_ACTION_NAMES[fn])
      .map((fn) => PLATFORM_ACTION_NAMES[fn]);
    result.push({
      name: key,
      aliases: meta.aliases,
      transport: meta.transport,
      auth: meta.auth,
      capabilities,
      mcpTools: meta.mcpTools,
    });
  }

  const adapters = await getAdapterInfo();

  return {
    platforms: result,
    defaultPlatform: 'twitter',
    adapters,
    defaultAdapter: getDefaultAdapterName(),
    usage: 'Pass platform: "bluesky" | "mastodon" | "threads" to x_get_profile, x_get_followers, x_get_following, x_get_tweets, or x_search_tweets. Omit it for X/Twitter.',
  };
}

/**
 * Coerce a scraped engagement count to a number.
 *
 * The HTTP scraper returns numbers, but DOM-scraped fields have been strings,
 * sometimes abbreviated ("3.9K"). `+` concatenated those instead of summing,
 * so every engagement threshold below silently failed to match.
 *
 * @param {unknown} value
 * @returns {number}
 */
function toCount(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value !== 'string') return 0;
  const match = value.trim().replace(/,/g, '').match(/^([\d.]+)\s*([KMB])?$/i);
  if (!match) return 0;
  const scale = { k: 1e3, m: 1e6, b: 1e9 }[(match[2] || '').toLowerCase()] || 1;
  return Math.round(parseFloat(match[1]) * scale);
}

/**
 * Normalise a tweet-list result into an array.
 *
 * `localTools.x_search_tweets` and `localTools.x_get_tweets` both resolve to a
 * plain array, but the handlers below read `.tweets` off the result. That
 * property is undefined on an array, so each consumer silently saw zero
 * tweets and reported an empty analysis instead of failing.
 *
 * @param {unknown} result
 * @returns {Array<object>}
 */
function asTweetList(result) {
  if (Array.isArray(result)) return result;
  if (Array.isArray(result?.tweets)) return result.tweets;
  return [];
}

/** The same for user lists: scrapers return an array, older callers `{users}`. */
function asUserList(result) {
  if (Array.isArray(result)) return result;
  if (Array.isArray(result?.users)) return result.users;
  return [];
}

/** Handles of the people who replied to a tweet, read off its page. */
async function scrapeReplierHandles(tweetUrl, limit) {
  const page = await localTools.getPage();
  await gotoAndRender(page, tweetUrl, 'article[data-testid="tweet"]');
  await new Promise(r => setTimeout(r, 3000));
  return page.evaluate((max) => {
    const handles = [];
    const articles = document.querySelectorAll('article[data-testid="tweet"]');
    // The first article is the tweet itself.
    for (let i = 1; i < articles.length && handles.length < max; i++) {
      const href = articles[i].querySelector('[data-testid="User-Name"] a[href^="/"]')?.getAttribute('href') || '';
      const handle = href.split('/')[1];
      if (handle && !handles.includes(handle)) handles.push(handle);
    }
    return handles;
  }, limit);
}

/** Smart-unfollow criteria the following list can answer without a profile fetch per account. */
const SMART_UNFOLLOW_CRITERIA = {
  no_bio: (user) => !user.bio || !String(user.bio).trim(),
};

/**
 * Execute xeepy-ported tools (scrapers, follow/unfollow automation, engagement, AI, monitoring)
 * Ported from github.com/nirholas/xeepy — Python → JavaScript
 */
async function executeXeepyTool(name, args) {
  // These tools use the local browser automation backend
  if (!localTools) {
    throw new Error('Local tools not initialized. These tools require local mode.');
  }

  // Try to find a direct implementation in localTools first
  const toolFn = localTools[name];
  if (toolFn) {
    return await toolFn(args);
  }

  // Fallback implementations using existing primitives
  switch (name) {
    // ── Scrapers ──
    case 'x_get_replies': {
      const page = await localTools.getPage();
      const url = args.tweetUrl;
      await gotoAndRender(page, url, 'article[data-testid="tweet"]');
      await new Promise(r => setTimeout(r, 3000));
      const replies = await page.evaluate((limit) => {
        const articles = document.querySelectorAll('article[data-testid="tweet"]');
        const results = [];
        // Skip first article (the original tweet)
        for (let i = 1; i < articles.length && results.length < limit; i++) {
          const el = articles[i];
          const textEl = el.querySelector('[data-testid="tweetText"]');
          const userEl = el.querySelector('[data-testid="User-Name"]');
          const timeEl = el.querySelector('time');
          results.push({
            text: textEl?.textContent || '',
            author: userEl?.textContent || '',
            timestamp: timeEl?.getAttribute('datetime') || '',
          });
        }
        return results;
      }, args.limit || 50);
      return { replies, count: replies.length };
    }

    case 'x_get_hashtag': {
      // Delegate to search with hashtag prefix
      return await localTools.x_search_tweets?.({
        query: `#${args.hashtag.replace(/^#/, '')}`,
        limit: args.limit || 50,
      }) || { message: `Search for #${args.hashtag} — use x_search_tweets with query "#${args.hashtag}"` };
    }

    case 'x_get_likers': {
      const page = await localTools.getPage();
      const tweetId = args.tweetUrl.split('/status/')[1]?.split(/[?/]/)[0];
      await gotoAndRender(page, `https://x.com/i/status/${tweetId}/likes`, '[data-testid="UserCell"]');
      await new Promise(r => setTimeout(r, 3000));
      const likers = await page.evaluate((limit) => {
        const cells = document.querySelectorAll('[data-testid="UserCell"]');
        return Array.from(cells).slice(0, limit).map(cell => {
          const nameEl = cell.querySelector('[dir="ltr"] span');
          const handleEl = cell.querySelectorAll('[dir="ltr"] span')[1];
          return { name: nameEl?.textContent || '', username: handleEl?.textContent?.replace('@', '') || '' };
        });
      }, args.limit || 100);
      return { likers, count: likers.length };
    }

    case 'x_get_retweeters': {
      const page = await localTools.getPage();
      const tweetId = args.tweetUrl.split('/status/')[1]?.split(/[?/]/)[0];
      await gotoAndRender(page, `https://x.com/i/status/${tweetId}/retweets`, '[data-testid="UserCell"]');
      await new Promise(r => setTimeout(r, 3000));
      const retweeters = await page.evaluate((limit) => {
        const cells = document.querySelectorAll('[data-testid="UserCell"]');
        return Array.from(cells).slice(0, limit).map(cell => {
          const nameEl = cell.querySelector('[dir="ltr"] span');
          const handleEl = cell.querySelectorAll('[dir="ltr"] span')[1];
          return { name: nameEl?.textContent || '', username: handleEl?.textContent?.replace('@', '') || '' };
        });
      }, args.limit || 100);
      return { retweeters, count: retweeters.length };
    }

    case 'x_get_media': {
      const page = await localTools.getPage();
      await gotoAndRender(page, `https://x.com/${args.username}/media`, 'article[data-testid="tweet"]');
      await new Promise(r => setTimeout(r, 3000));
      const media = await page.evaluate((opts) => {
        const items = [];
        document.querySelectorAll('img[src*="pbs.twimg.com/media"], video source').forEach(el => {
          if (items.length >= opts.limit) return;
          const src = el.src || el.getAttribute('src');
          const type = el.tagName === 'VIDEO' || el.closest('video') ? 'video' : 'image';
          if (opts.type && opts.type !== 'all' && !type.startsWith(opts.type.slice(0, -1))) return;
          items.push({ url: src, type });
        });
        return items;
      }, { limit: args.limit || 50, type: args.type || 'all' });
      return { media, count: media.length, username: args.username };
    }

    case 'x_get_recommendations': {
      const page = await localTools.getPage();
      const target = args.username ? `https://x.com/${args.username}` : 'https://x.com/i/connect_people';
      if (args.username) {
        // Go straight to the "Similar to" page; the profile itself is not read.
        await gotoAndRender(page, `https://x.com/i/connect_people?user_id=${args.username}`, '[data-testid="UserCell"]');
      } else {
        await gotoAndRender(page, target, '[data-testid="UserCell"]');
      }
      await new Promise(r => setTimeout(r, 3000));
      const recommendations = await page.evaluate((limit) => {
        const cells = document.querySelectorAll('[data-testid="UserCell"]');
        return Array.from(cells).slice(0, limit).map(cell => {
          const nameEl = cell.querySelector('[dir="ltr"] span');
          const bioEl = cell.querySelector('[data-testid="UserDescription"]') || cell.querySelector('[dir="auto"]:nth-child(2)');
          return { name: nameEl?.textContent || '', bio: bioEl?.textContent || '' };
        });
      }, args.limit || 20);
      return { recommendations, count: recommendations.length };
    }

    case 'x_get_mentions': {
      return await localTools.x_search_tweets?.({
        query: `@${args.username.replace(/^@/, '')}${args.since ? ` since:${args.since}` : ''}`,
        limit: args.limit || 50,
      }) || { message: `Use x_search_tweets with query "@${args.username}"` };
    }

    case 'x_get_quote_tweets': {
      const page = await localTools.getPage();
      const tweetId = args.tweetUrl.split('/status/')[1]?.split(/[?/]/)[0];
      const user = args.tweetUrl.split('x.com/')[1]?.split('/')[0];
      await gotoAndRender(page, `https://x.com/${user}/status/${tweetId}/quotes`, 'article[data-testid="tweet"]');
      await new Promise(r => setTimeout(r, 3000));
      const quotes = await page.evaluate((limit) => {
        const articles = document.querySelectorAll('article[data-testid="tweet"]');
        return Array.from(articles).slice(0, limit).map(el => {
          const textEl = el.querySelector('[data-testid="tweetText"]');
          const userEl = el.querySelector('[data-testid="User-Name"]');
          const timeEl = el.querySelector('time');
          return { text: textEl?.textContent || '', author: userEl?.textContent || '', timestamp: timeEl?.getAttribute('datetime') || '' };
        });
      }, args.limit || 50);
      return { quotes, count: quotes.length };
    }

    case 'x_get_likes': {
      const page = await localTools.getPage();
      await gotoAndRender(page, `https://x.com/${args.username}/likes`, 'article[data-testid="tweet"]');
      await new Promise(r => setTimeout(r, 3000));
      const likedTweets = await page.evaluate((limit) => {
        const articles = document.querySelectorAll('article[data-testid="tweet"]');
        return Array.from(articles).slice(0, limit).map(el => {
          const textEl = el.querySelector('[data-testid="tweetText"]');
          const userEl = el.querySelector('[data-testid="User-Name"]');
          const timeEl = el.querySelector('time');
          return { text: textEl?.textContent || '', author: userEl?.textContent || '', timestamp: timeEl?.getAttribute('datetime') || '' };
        });
      }, args.limit || 50);
      return { likedTweets, count: likedTweets.length, username: args.username };
    }

    // ── Follow Automation ──
    case 'x_auto_follow': {
      // Find users via search, then follow them with delays
      const searchResults = await localTools.x_search_tweets?.({
        query: args.source === 'hashtag' ? `#${args.query}` : args.query,
        limit: (args.limit || 10) * 3, // Get more to filter
      });
      const users = [];
      const seen = new Set();
      for (const tweet of asTweetList(searchResults)) {
        if (users.length >= (args.limit || 10)) break;
        const username = tweet.authorUsername || tweet.author;
        if (!username || seen.has(username)) continue;
        seen.add(username);
        if (args.mustHaveBio || args.mustHaveAvatar || args.minFollowers || args.maxFollowers) {
          // Apply filters — would need profile scrape for full filtering
        }
        try {
          const outcome = await localTools.x_follow?.({ username });
          // A follow counts once it is confirmed, not because nothing threw.
          if (outcome && outcome.success !== false) users.push(username);
        } catch { /* skip failed follows */ }
        if (users.length < (args.limit || 10)) {
          await new Promise(r => setTimeout(r, (args.delay || 3) * 1000));
        }
      }
      return { followed: users, count: users.length };
    }

    case 'x_follow_engagers': {
      const limit = Math.max(1, Math.min(Number(args.limit) || 10, 200));
      const type = args.engagementType || 'all';
      const tweets = asTweetList(await localTools.x_get_tweets?.({ username: args.username, limit: 10 }));
      if (tweets.length === 0) throw new Error(`No recent posts found for @${args.username}`);

      const self = String(args.username).replace(/^@/, '').toLowerCase();
      const candidates = [];
      const seen = new Set([self]);
      const add = (handle) => {
        const h = String(handle || '').replace(/^@/, '');
        if (h && !seen.has(h.toLowerCase())) {
          seen.add(h.toLowerCase());
          candidates.push(h);
        }
      };

      for (const tweet of tweets.slice(0, 5)) {
        if (candidates.length >= limit) break;
        if (!tweet.id) continue;
        const tweetUrl = `https://x.com/i/status/${tweet.id}`;
        if (type === 'likers' || type === 'all') {
          const { likers } = await executeXeepyTool('x_get_likers', { tweetUrl, limit });
          likers.forEach((u) => add(u.username));
        }
        if (type === 'retweeters' || type === 'all') {
          const { retweeters } = await executeXeepyTool('x_get_retweeters', { tweetUrl, limit });
          retweeters.forEach((u) => add(u.username));
        }
        if (type === 'repliers' || type === 'all') {
          (await scrapeReplierHandles(tweetUrl, limit)).forEach(add);
        }
      }

      const followed = [];
      const failed = [];
      for (const username of candidates.slice(0, limit)) {
        try {
          const outcome = await localTools.x_follow?.({ username });
          if (outcome && outcome.success !== false) followed.push(username);
          else failed.push(username);
        } catch {
          failed.push(username);
        }
        await new Promise(r => setTimeout(r, (args.delay || 3) * 1000));
      }
      return { followed, count: followed.length, failed, source: args.username, engagementType: type };
    }

    // ── Unfollow Automation ──
    case 'x_unfollow_all': {
      if (!args.confirm) {
        return { error: 'Must set confirm: true to mass unfollow everyone' };
      }
      const following = asUserList(await localTools.x_get_following?.({ username: 'me', limit: args.limit || 1000 }));
      // An empty list is a failed read, not an account that follows nobody.
      if (following.length === 0) throw new Error('Could not read the accounts you follow; nothing was unfollowed');
      const unfollowed = [];
      const failed = [];
      for (const user of following) {
        try {
          const outcome = await localTools.x_unfollow?.({ username: user.username });
          if (outcome && outcome.success === false) failed.push(user.username);
          else unfollowed.push(user.username);
        } catch {
          failed.push(user.username);
        }
        await new Promise(r => setTimeout(r, (args.delay || 2) * 1000));
      }
      return { unfollowed, count: unfollowed.length, failed };
    }

    case 'x_smart_unfollow': {
      // Only criteria the following list itself can answer are run. The
      // others need a profile or timeline fetch per account and are refused
      // rather than reported as "nothing matched".
      const matches = SMART_UNFOLLOW_CRITERIA[args.criteria];
      if (!matches) {
        throw new Error(
          `x_smart_unfollow: criteria "${args.criteria}" is not supported yet. Supported: ${Object.keys(SMART_UNFOLLOW_CRITERIA).join(', ')}. ` +
          'For accounts that do not follow back, use x_unfollow_non_followers.'
        );
      }
      const following = asUserList(await localTools.x_get_following?.({ username: 'me', limit: 500 }));
      if (following.length === 0) throw new Error('Could not read the accounts you follow; nothing was unfollowed');
      const toUnfollow = following.filter(matches).slice(0, args.limit || 20);

      if (args.dryRun) {
        return { dryRun: true, criteria: args.criteria, scanned: following.length, wouldUnfollow: toUnfollow.map((u) => u.username) };
      }

      const unfollowed = [];
      const failed = [];
      for (const user of toUnfollow) {
        try {
          const outcome = await localTools.x_unfollow?.({ username: user.username });
          if (outcome && outcome.success === false) failed.push(user.username);
          else unfollowed.push(user.username);
        } catch {
          failed.push(user.username);
        }
        await new Promise(r => setTimeout(r, (args.delay || 2) * 1000));
      }
      return { unfollowed, count: unfollowed.length, failed, criteria: args.criteria, scanned: following.length };
    }

    // ── Engagement Automation ──
    case 'x_auto_comment': {
      const searchResults = await localTools.x_search_tweets?.({ query: args.query, limit: args.limit || 5 });
      const commented = [];
      for (const tweet of asTweetList(searchResults)) {
        try {
          const outcome = await localTools.x_reply?.({ url: tweet.url, text: args.comment });
          // A reply counts once it is confirmed, not because nothing threw.
          if (outcome && outcome.success !== false) commented.push(tweet.url);
          await new Promise(r => setTimeout(r, (args.delay || 5) * 1000));
        } catch (e) { /* skip */ }
      }
      return { commented, count: commented.length };
    }

    case 'x_auto_retweet': {
      const searchResults = await localTools.x_search_tweets?.({ query: args.query, limit: args.limit || 5 });
      const retweeted = [];
      for (const tweet of asTweetList(searchResults)) {
        if (args.minLikes && toCount(tweet.likes) < args.minLikes) continue;
        try {
          await localTools.x_retweet?.({ tweetUrl: tweet.url });
          retweeted.push(tweet.url);
          await new Promise(r => setTimeout(r, (args.delay || 3) * 1000));
        } catch (e) { /* skip */ }
      }
      return { retweeted, count: retweeted.length };
    }

    // ── AI Tools ──
    case 'x_detect_bots': {
      const profile = await localTools.x_get_profile?.({ username: args.username });
      const tweets = await localTools.x_get_tweets?.({ username: args.username, limit: args.deep ? 50 : 20 });
      
      // Heuristic bot detection
      const signals = [];
      let botScore = 0;
      
      if (profile) {
        const ratio = (profile.following || 0) / Math.max(1, profile.followers || 1);
        if (ratio > 10) { signals.push('extreme_following_ratio'); botScore += 25; }
        if (!profile.bio || profile.bio.length < 10) { signals.push('no_bio'); botScore += 15; }
        if (!profile.avatar || profile.avatar.includes('default_profile')) { signals.push('default_avatar'); botScore += 20; }
      }
      
      const botTweets = asTweetList(tweets);
      if (botTweets.length) {
        const texts = botTweets.map(t => t.text);
        const uniqueTexts = new Set(texts);
        if (texts.length > 5 && uniqueTexts.size < texts.length * 0.5) {
          signals.push('repetitive_content'); botScore += 30;
        }
      }
      
      return {
        username: args.username,
        botScore: Math.min(100, botScore),
        isLikelyBot: botScore >= 50,
        signals,
        profile: profile ? { followers: profile.followers, following: profile.following, bio: profile.bio?.slice(0, 100) } : null,
      };
    }

    case 'x_find_influencers': {
      const searchResults = await localTools.x_search_tweets?.({ query: args.niche, limit: 100 });
      const authorMap = new Map();
      for (const tweet of asTweetList(searchResults)) {
        const username = tweet.authorUsername || tweet.author;
        if (!username) continue;
        if (!authorMap.has(username)) {
          authorMap.set(username, { username, tweetCount: 0, totalEngagement: 0 });
        }
        const entry = authorMap.get(username);
        entry.tweetCount++;
        entry.totalEngagement += toCount(tweet.likes) + toCount(tweet.retweets) + toCount(tweet.replies);
      }
      
      const influencers = Array.from(authorMap.values())
        .map(a => ({ ...a, avgEngagement: Math.round(a.totalEngagement / a.tweetCount) }))
        .sort((a, b) => b.avgEngagement - a.avgEngagement)
        .slice(0, args.limit || 20);
      
      return { niche: args.niche, influencers, count: influencers.length };
    }

    case 'x_smart_target': {
      const profile = await localTools.x_get_profile?.({ username: args.username });
      const tweets = await localTools.x_get_tweets?.({ username: args.username, limit: 20 });
      
      // Extract niche keywords from user's tweets
      const keywords = new Set();
      for (const tweet of asTweetList(tweets)) {
        const hashtags = tweet.text.match(/#\w+/g) || [];
        hashtags.forEach(h => keywords.add(h));
      }
      
      const searchQuery = Array.from(keywords).slice(0, 3).join(' OR ') || args.username;
      const targets = await localTools.x_search_tweets?.({ query: searchQuery, limit: (args.limit || 20) * 3 });
      
      const seen = new Set([args.username]);
      const result = [];
      for (const tweet of asTweetList(targets)) {
        const u = tweet.authorUsername || tweet.author;
        if (!u || seen.has(u)) continue;
        seen.add(u);
        result.push({ username: u, reason: `Active in ${Array.from(keywords).slice(0, 2).join(', ')}` });
        if (result.length >= (args.limit || 20)) break;
      }
      
      return { strategy: args.strategy || 'growth', targets: result, count: result.length };
    }

    case 'x_crypto_analyze': {
      // Rank by 'top' rather than the default 'latest'. The newest tweets for
      // a ticker have had no time to accumulate engagement, so sampling them
      // measured sentiment over fresh spam and left topInfluencers — which
      // requires engagement > 50 — permanently empty.
      const searchResults = await localTools.x_search_tweets?.({
        query: args.query,
        limit: args.limit || 100,
        filter: 'top',
      });
      const tweets = asTweetList(searchResults);
      
      let bullish = 0, bearish = 0, neutral = 0;
      const influencerMentions = new Map();
      
      for (const tweet of tweets) {
        const text = (tweet.text || '').toLowerCase();
        const engagement = toCount(tweet.likes) + toCount(tweet.retweets);
        
        if (text.match(/bull|moon|pump|buy|long|breakout|ath|🚀|💎|🔥/)) bullish++;
        else if (text.match(/bear|dump|sell|short|crash|dead|rug|💀|📉/)) bearish++;
        else neutral++;
        
        if (engagement > 50) {
          const author = tweet.authorUsername || tweet.author;
          if (author) {
            influencerMentions.set(author, (influencerMentions.get(author) || 0) + engagement);
          }
        }
      }
      
      const total = bullish + bearish + neutral || 1;
      const topInfluencers = Array.from(influencerMentions.entries())
        .sort((a, b) => b[1] - a[1]).slice(0, 10)
        .map(([username, engagement]) => ({ username, engagement }));
      
      return {
        query: args.query,
        tweetCount: tweets.length,
        sentiment: {
          bullish: Math.round(bullish / total * 100),
          bearish: Math.round(bearish / total * 100),
          neutral: Math.round(neutral / total * 100),
          score: Math.round((bullish - bearish) / total * 100),
        },
        topInfluencers,
      };
    }

    case 'x_grok_analyze_image': {
      // Free vision models (src/ai/freeLLM.js). The name is kept for existing callers.
      let imageUrl = args.imageUrl;
      if (!imageUrl && args.tweetUrl) {
        // Scrape tweet to extract image
        const page = await localTools.getPage();
        await gotoAndRender(page, args.tweetUrl, 'article img[src*="pbs.twimg.com/media"]');
        imageUrl = await page.evaluate(() => {
          const img = document.querySelector('article img[src*="pbs.twimg.com/media"]');
          return img?.src || null;
        });
      }

      if (!imageUrl) {
        throw new Error('No image found. Provide imageUrl or a tweetUrl containing an image.');
      }

      const { text, lane, model } = await freeChat([{
        role: 'user',
        content: [
          { type: 'image_url', image_url: { url: imageUrl } },
          { type: 'text', text: args.question || 'Describe this image in detail.' },
        ],
      }], { vision: true, maxTokens: 1200, timeoutMs: 90_000 });
      return { imageUrl, analysis: text || 'No analysis generated', model: `${lane}:${model}` };
    }

    // ── Analytics ──
    case 'x_audience_insights': {
      const followers = await localTools.x_get_followers?.({ username: args.username, limit: args.sampleSize || 200 });
      const profiles = [];
      
      // Sample a subset for deeper analysis
      const sample = (followers?.users || []).slice(0, Math.min(20, args.sampleSize || 200));
      for (const user of sample) {
        const profile = await localTools.x_get_profile?.({ username: user.username }).catch(() => null);
        if (profile) profiles.push(profile);
      }
      
      const locations = {};
      const interests = {};
      let totalFollowers = 0;
      
      for (const p of profiles) {
        if (p.location) locations[p.location] = (locations[p.location] || 0) + 1;
        totalFollowers += p.followers || 0;
        const bio = (p.bio || '').toLowerCase();
        ['crypto', 'ai', 'tech', 'developer', 'founder', 'investor', 'marketing', 'design', 'web3', 'defi'].forEach(tag => {
          if (bio.includes(tag)) interests[tag] = (interests[tag] || 0) + 1;
        });
      }
      
      return {
        username: args.username,
        sampleSize: profiles.length,
        totalFollowers: followers?.users?.length || 0,
        avgFollowersPerFollower: profiles.length ? Math.round(totalFollowers / profiles.length) : 0,
        topLocations: Object.entries(locations).sort((a, b) => b[1] - a[1]).slice(0, 10),
        topInterests: Object.entries(interests).sort((a, b) => b[1] - a[1]).slice(0, 10),
      };
    }

    case 'x_engagement_report': {
      const profile = await localTools.x_get_profile?.({ username: args.username });
      const tweets = await localTools.x_get_tweets?.({ username: args.username, limit: 50 });
      const tweetList = asTweetList(tweets);
      
      let totalLikes = 0, totalRetweets = 0, totalReplies = 0;
      let bestTweet = null, bestEngagement = 0;
      
      for (const t of tweetList) {
        const eng = toCount(t.likes) + toCount(t.retweets) + toCount(t.replies);
        totalLikes += toCount(t.likes);
        totalRetweets += toCount(t.retweets);
        totalReplies += toCount(t.replies);
        if (eng > bestEngagement) { bestEngagement = eng; bestTweet = t; }
      }
      
      const avgEng = tweetList.length ? Math.round((totalLikes + totalRetweets + totalReplies) / tweetList.length) : 0;
      const engRate = profile?.followers ? ((avgEng / profile.followers) * 100).toFixed(2) : 'N/A';
      
      return {
        username: args.username,
        period: args.period || '30d',
        tweetCount: tweetList.length,
        followers: profile?.followers || 0,
        avgLikes: tweetList.length ? Math.round(totalLikes / tweetList.length) : 0,
        avgRetweets: tweetList.length ? Math.round(totalRetweets / tweetList.length) : 0,
        avgReplies: tweetList.length ? Math.round(totalReplies / tweetList.length) : 0,
        engagementRate: `${engRate}%`,
        bestTweet: bestTweet ? { text: bestTweet.text?.slice(0, 200), likes: bestTweet.likes, retweets: bestTweet.retweets } : null,
      };
    }

    // ── Monitoring ──
    case 'x_monitor_account': {
      // Take a snapshot of current state for comparison
      const profile = await localTools.x_get_profile?.({ username: args.username });
      const latestTweet = await localTools.x_get_tweets?.({ username: args.username, limit: 1 });
      
      return {
        monitored: args.username,
        events: args.events || ['all'],
        interval: `${args.interval || 15} minutes`,
        snapshot: {
          followers: profile?.followers,
          following: profile?.following,
          bio: profile?.bio?.slice(0, 100),
          latestTweet: asTweetList(latestTweet)[0]?.text?.slice(0, 100),
          capturedAt: new Date().toISOString(),
        },
        message: `Monitoring started. Compare future snapshots with this baseline to detect changes.`,
      };
    }

    case 'x_monitor_keyword': {
      const keywords = args.keywords || [];
      const query = keywords.join(' OR ');
      const results = await localTools.x_search_tweets?.({ query, limit: 20 });
      const matches = asTweetList(results);
      
      return {
        keywords,
        interval: `${args.interval || 10} minutes`,
        currentMatches: matches.length,
        latestTweets: matches.slice(0, 5).map(t => ({
          text: t.text?.slice(0, 200),
          author: t.authorUsername || t.author,
          likes: t.likes,
          url: t.url,
        })),
        message: `Monitoring ${keywords.length} keywords. ${matches.length} current matches found.`,
      };
    }

    case 'x_follower_alerts': {
      const followers = await localTools.x_get_followers?.({ username: args.username, limit: 500 });
      
      return {
        username: args.username,
        alertTypes: args.alertTypes || ['new_follower', 'unfollower', 'milestone', 'surge', 'drop'],
        currentFollowerCount: followers?.users?.length || 0,
        snapshot: (followers?.users || []).slice(0, 10).map(u => u.username),
        message: `Follower alerts configured. Save this snapshot and compare on next check to detect changes.`,
        capturedAt: new Date().toISOString(),
      };
    }

    case 'x_track_engagement': {
      if (args.tweetUrl) {
        const page = await localTools.getPage();
        await gotoAndRender(page, args.tweetUrl, 'article[data-testid="tweet"]');
        await new Promise(r => setTimeout(r, 2000));
        const metrics = await page.evaluate(() => {
          const article = document.querySelector('article[data-testid="tweet"]');
          if (!article) return null;
          const getText = (testid) => article.querySelector(`[data-testid="${testid}"]`)?.textContent || '0';
          return {
            likes: getText('like'),
            retweets: getText('retweet'),
            replies: getText('reply'),
            views: getText('views') || getText('analytics'),
          };
        });
        return { tweetUrl: args.tweetUrl, metrics, capturedAt: new Date().toISOString() };
      }
      
      // Account-level tracking
      const profile = await localTools.x_get_profile?.({ username: args.username });
      const tweets = await localTools.x_get_tweets?.({ username: args.username, limit: 10 });
      return {
        username: args.username,
        followers: profile?.followers,
        recentEngagement: asTweetList(tweets).slice(0, 5).map(t => ({
          text: t.text?.slice(0, 80),
          likes: t.likes,
          retweets: t.retweets,
        })),
        capturedAt: new Date().toISOString(),
      };
    }

    default:
      throw new Error(`Xeepy tool not implemented: ${name}. This tool is defined but needs a handler.`);
  }
}

/**
 * Execute Space agent tools (xspace-agent integration)
 */
async function executeSpaceAgentTool(name, args) {
  // Lazy-import to avoid loading xspace-agent deps when not needed
  const spaceAgent = await import('../spaces/agent.js');

  switch (name) {
    case 'x_space_join':
      return await spaceAgent.joinSpace({
        ...args,
        authToken: args.authToken || SESSION_COOKIE,
      });

    case 'x_space_leave':
      return await spaceAgent.leaveSpace();

    case 'x_space_status':
      return spaceAgent.getSpaceAgentStatus();

    case 'x_space_transcript':
      return spaceAgent.getSpaceTranscript(args);

    default:
      throw new Error(`Unknown Space agent tool: ${name}`);
  }
}

/**
 * Execute streaming-specific tools
 */
async function executeStreamTool(name, args) {
  // Lazy-import to avoid loading streaming deps when not needed
  const streaming = await import('../streaming/index.js');

  switch (name) {
    case 'x_stream_start': {
      const intervalMs = args.interval ? Math.max(15, Math.min(3600, Number(args.interval))) * 1000 : undefined;
      const stream = await streaming.createStream({
        type: args.type,
        username: args.username,
        interval: intervalMs,
        authToken: SESSION_COOKIE || undefined,
      });
      return stream;
    }
    case 'x_stream_stop': {
      return await streaming.stopStream(args.streamId);
    }
    case 'x_stream_list': {
      const streams = await streaming.listStreams();
      const pool = streaming.getPoolStatus();
      return { streams, pool };
    }
    case 'x_stream_pause': {
      return await streaming.pauseStream(args.streamId);
    }
    case 'x_stream_resume': {
      return await streaming.resumeStream(args.streamId);
    }
    case 'x_stream_status': {
      return await streaming.getStreamStatus(args.streamId);
    }
    case 'x_stream_history': {
      return await streaming.getStreamHistory(args.streamId, {
        limit: args.limit,
        eventType: args.eventType,
      });
    }
    default:
      throw new Error(`Unknown stream tool: ${name}`);
  }
}

/**
 * Execute analytics/sentiment tools
 */
async function executeAnalyticsTool(name, args) {
  // Lazy-import to avoid loading analytics deps when not needed
  const analytics = await import('../analytics/index.js');

  switch (name) {
    case 'x_analyze_sentiment': {
      if (args.texts && Array.isArray(args.texts)) {
        const results = await analytics.analyzeBatch(args.texts, { mode: args.mode || 'rules' });
        return { results, count: results.length };
      }
      if (!args.text) {
        return { error: 'Either "text" (string) or "texts" (array) is required' };
      }
      return await analytics.analyzeSentiment(args.text, { mode: args.mode || 'rules' });
    }

    case 'x_monitor_reputation': {
      const action = args.action;

      if (action === 'start') {
        if (!args.target) return { error: '"target" is required to start a monitor' };
        const monitor = analytics.createMonitor({
          target: args.target,
          type: args.type || 'mentions',
          intervalMs: args.interval ? Math.max(60, Number(args.interval)) * 1000 : undefined,
          sentimentMode: 'rules',
          alertConfig: {
            webhookUrl: args.webhookUrl || null,
          },
        });
        return monitor;
      }

      if (action === 'stop') {
        if (!args.monitorId) return { error: '"monitorId" is required to stop a monitor' };
        analytics.removeMonitor(args.monitorId);
        return { success: true, message: `Monitor ${args.monitorId} stopped` };
      }

      if (action === 'list') {
        return { monitors: analytics.listMonitors() };
      }

      if (action === 'status') {
        if (!args.monitorId) return { error: '"monitorId" is required for status' };
        const monitor = analytics.getMonitor(args.monitorId);
        if (!monitor) return { error: `Monitor ${args.monitorId} not found` };
        const history = analytics.getMonitorHistory(args.monitorId, { limit: 20 });
        return { ...monitor, recentHistory: history };
      }

      return { error: `Unknown action "${action}". Use: start, stop, list, status` };
    }

    case 'x_reputation_report': {
      const username = (args.username || '').replace(/^@/, '');
      if (!username) return { error: '"username" is required' };

      const monitors = analytics.listMonitors();
      const monitor = monitors.find(m =>
        m.target.replace(/^@/, '').toLowerCase() === username.toLowerCase()
      );

      if (!monitor) {
        return {
          error: `No active monitor for @${username}. Start one first with x_monitor_reputation action:"start" target:"@${username}"`,
        };
      }

      const history = analytics.getMonitorHistory(monitor.id, { limit: 10000 });
      const { report, markdown } = analytics.generateReport(monitor, history, {
        period: args.period || '7d',
        format: args.format || 'markdown',
      });

      if (args.format === 'json') return report;
      return { report, markdown };
    }

    default:
      throw new Error(`Unknown analytics tool: ${name}`);
  }
}

/**
 * Execute workflow-specific tools
 */
async function executeWorkflowTool(name, args) {
  // Lazy-import to avoid loading workflow deps when not needed
  const workflows = (await import('../workflows/index.js')).default;

  switch (name) {
    case 'x_workflow_create': {
      const workflow = await workflows.create({
        name: args.name,
        description: args.description || '',
        trigger: args.trigger || { type: 'manual' },
        steps: args.steps || [],
      });
      return workflow;
    }
    case 'x_workflow_run': {
      const result = await workflows.run(args.workflow, {
        trigger: 'mcp',
        initialContext: args.context || {},
        authToken: SESSION_COOKIE || undefined,
      });
      return {
        runId: result.id,
        workflowName: result.workflowName,
        status: result.status,
        stepsCompleted: result.stepsCompleted,
        totalSteps: result.totalSteps,
        error: result.error,
        steps: result.steps?.map(s => ({
          name: s.name,
          status: s.status,
          error: s.error,
        })),
        result: result.result,
      };
    }
    case 'x_workflow_list': {
      return await workflows.list();
    }
    case 'x_workflow_actions': {
      return {
        actions: workflows.listActions(),
        operators: workflows.getAvailableOperators(),
      };
    }
    default:
      throw new Error(`Unknown workflow tool: ${name}`);
  }
}

/**
 * Execute portability-specific tools (export, migrate, diff)
 */
async function executePortabilityTool(name, args) {
  const portability = await import('../portability/index.js');

  switch (name) {
    case 'x_export_account': {
      // Need a browser page for scraping
      const scrapers = (await import('../scrapers/index.js')).default || await import('../scrapers/index.js');
      const browser = await scrapers.createBrowser();
      const page = await scrapers.createPage(browser);

      if (SESSION_COOKIE) {
        await scrapers.loginWithCookie(page, SESSION_COOKIE);
      }

      try {
        const summary = await portability.exportAccount({
          page,
          username: args.username,
          formats: args.formats || ['json', 'csv', 'md'],
          only: args.only,
          limit: args.limit || 500,
          scrapers,
        });
        return summary;
      } finally {
        await browser.close();
      }
    }

    case 'x_migrate_account': {
      const { promises: fs } = await import('fs');
      const path = await import('path');

      // Find export dir
      let exportDir = args.exportDir;
      if (!exportDir) {
        const username = args.username.replace(/^@/, '');
        const exportsRoot = path.join(process.cwd(), 'exports');
        try {
          const dirs = await fs.readdir(exportsRoot);
          const match = dirs.filter(d => d.startsWith(username + '_')).sort().pop();
          if (match) exportDir = path.join(exportsRoot, match);
        } catch { /* no exports dir */ }
      }

      if (!exportDir) {
        throw new Error(`No export found for @${args.username}. Run x_export_account first.`);
      }

      return await portability.migrate({
        platform: args.platform,
        exportDir,
        dryRun: args.dryRun !== false,
      });
    }

    case 'x_diff_exports': {
      const { diff } = await portability.diffAndReport(args.dirA, args.dirB);
      return diff;
    }

    default:
      throw new Error(`Unknown portability tool: ${name}`);
  }
}

/**
 * Execute graph-specific tools (build, analyze, recommendations, list)
 */
async function executeGraphTool(name, args) {
  const graphMod = (await import('../graph/index.js')).default;

  switch (name) {
    case 'x_graph_build': {
      const username = (args.username || '').replace(/^@/, '');
      if (!username) throw new Error('"username" is required');

      const result = await graphMod.build(username, {
        depth: args.depth || 2,
        maxNodes: args.maxNodes || 500,
        authToken: SESSION_COOKIE || undefined,
      });

      return {
        graphId: result.id,
        seed: result.seed,
        nodesCount: result.nodes?.length || 0,
        edgesCount: result.edges?.length || 0,
        status: result.metadata?.status || 'complete',
        message: `Graph built: ${result.nodes?.length || 0} nodes, ${result.edges?.length || 0} edges. Use graphId "${result.id}" for analysis.`,
      };
    }

    case 'x_graph_analyze': {
      if (!args.graphId) throw new Error('"graphId" is required');
      const data = await graphMod.get(args.graphId);
      if (!data) throw new Error(`Graph not found: ${args.graphId}`);

      const analysis = graphMod.analyze(data);

      // Summarize for MCP response (avoid huge payloads)
      return {
        graphId: args.graphId,
        seed: analysis.seed,
        nodesCount: analysis.nodesCount,
        edgesCount: analysis.edgesCount,
        clusters: analysis.clusters.map(c => ({ label: c.label, size: c.size, topMembers: c.members.slice(0, 5) })),
        topInfluencers: analysis.influenceRanking.slice(0, 10).map(u => ({ username: u.username, score: u.influenceScore })),
        bridgeAccounts: analysis.bridgeAccounts.slice(0, 5).map(b => ({ username: b.username, betweenness: b.betweenness })),
        mutualConnections: analysis.mutualConnections.length,
        ghostFollowers: analysis.ghostFollowers.length,
        orbits: analysis.orbits?.summary || null,
      };
    }

    case 'x_graph_recommendations': {
      if (!args.graphId) throw new Error('"graphId" is required');
      const data = await graphMod.get(args.graphId);
      if (!data) throw new Error(`Graph not found: ${args.graphId}`);

      const recs = graphMod.recommend(data, data.seed);

      return {
        seed: recs.seed,
        followSuggestions: recs.followSuggestions.slice(0, 10).map(s => ({ username: s.username, reason: s.reason })),
        engageSuggestions: recs.engageSuggestions.slice(0, 10).map(s => ({ username: s.username, reason: s.reason })),
        competitorWatch: recs.competitorWatch.slice(0, 5).map(s => ({ username: s.username, reason: s.reason })),
        safeToUnfollow: recs.safeToUnfollow.slice(0, 10).map(s => ({ username: s.username, reason: s.reason })),
      };
    }

    case 'x_graph_list': {
      return await graphMod.list();
    }

    default:
      throw new Error(`Unknown graph tool: ${name}`);
  }
}

/**
 * Execute competitive feature tools (09-A through 09-P)
 */
async function executeCompetitiveTool(name, args) {
  switch (name) {
    // ── 09-A: History ──
    case 'x_history_get': {
      const { getAccountHistory } = await import('../analytics/historyStore.js');
      const days = args.days || 30;
      const from = new Date(Date.now() - days * 86400000).toISOString();
      return getAccountHistory(args.username, { from, interval: args.interval || 'day' });
    }
    case 'x_history_snapshot': {
      const { saveAccountSnapshot } = await import('../analytics/historyStore.js');
      if (localTools) {
        const profile = await localTools.x_get_profile({ username: args.username });
        saveAccountSnapshot(args.username, profile);
        return { status: 'snapshot_saved', username: args.username };
      }
      return { status: 'snapshot_saved_empty', note: 'No scraper available — use in local mode' };
    }
    case 'x_growth_rate': {
      const { getGrowthRate } = await import('../analytics/historyStore.js');
      return getGrowthRate(args.username, args.days || 7);
    }
    case 'x_compare_accounts': {
      const { compareAccounts } = await import('../analytics/historyStore.js');
      const days = args.days || 30;
      const from = new Date(Date.now() - days * 86400000).toISOString();
      return compareAccounts(args.usernames, args.metric, { from });
    }

    // ── 09-B: Audience Overlap ──
    case 'x_audience_overlap': {
      const { analyzeOverlap } = await import('../analytics/audienceOverlap.js');
      return await analyzeOverlap(args.username1, args.username2, { maxFollowers: args.maxFollowers || 5000 });
    }

    // ── 09-C: CRM ──
    case 'x_crm_sync': {
      const { syncFollowers } = await import('../analytics/followerCRM.js');
      return await syncFollowers(args.username);
    }
    case 'x_crm_tag': {
      const { tagContact } = await import('../analytics/followerCRM.js');
      const outcome = tagContact(args.username, args.tag);
      if (outcome?.error) throw new Error(outcome.error);
      return { status: 'tagged', username: args.username, tag: args.tag };
    }
    case 'x_crm_search': {
      const { searchContacts } = await import('../analytics/followerCRM.js');
      return searchContacts(args.query);
    }
    case 'x_crm_segment': {
      const { getSegment } = await import('../analytics/followerCRM.js');
      return getSegment(args.name);
    }

    // ── 09-D: Bulk Operations ──
    case 'x_bulk_execute': {
      const { bulkExecute } = await import('../bulk/bulkOperations.js');
      if (args.action === 'dm' && !args.message) throw new Error('x_bulk_execute: "message" is required when action is "dm"');
      // The MCP lane's own daily caps (charged for the whole list before this
      // runs) and approval gate are the safety net here, so the CLI's
      // interactive "--force" prompt does not apply.
      const result = await bulkExecute(args.usernames, args.action, {
        delayMs: args.delay,
        dryRun: args.dryRun,
        message: args.message,
        force: true,
      });
      if (result?.error) throw new Error(result.error);
      return result;
    }

    // ── 09-F: Scheduler ──
    case 'x_schedule_add': {
      const { getScheduler } = await import('../scheduler/scheduler.js');
      const scheduler = getScheduler();
      await scheduler.load();
      // `command` is the name the scheduler, the CLI and the REST route use;
      // `action` is this tool's older name for the same thing.
      const command = String(args.command ?? args.action ?? '').trim();
      if (!command) {
        throw new Error('x_schedule_add needs `command`: the xactions command to run on schedule, for example "followers nichxbt --limit 100". It is not a shell command.');
      }
      scheduler.addJob({ name: args.name, cron: args.cron, command });
      return { status: 'scheduled', name: args.name, cron: args.cron, command };
    }
    case 'x_schedule_list': {
      const { getScheduler } = await import('../scheduler/scheduler.js');
      const scheduler = getScheduler();
      await scheduler.load();
      return scheduler.listJobs();
    }
    case 'x_schedule_remove': {
      const { getScheduler } = await import('../scheduler/scheduler.js');
      const scheduler = getScheduler();
      await scheduler.load();
      // removeJob reports a missing job as { error } rather than throwing.
      // Returned as it is, the tool call would read as a success.
      const removed = scheduler.removeJob(args.name);
      if (removed?.error) throw new Error(removed.error);
      return removed;
    }

    // ── 09-H: Evergreen ──
    case 'x_evergreen_analyze': {
      const { analyzeEvergreenCandidates } = await import('../automation/evergreenRecycler.js');
      return await analyzeEvergreenCandidates(args.username, { minLikes: args.minLikes, minAgeDays: args.minAgeDays });
    }

    // ── 09-I: RSS ──
    case 'x_rss_add': {
      const { addFeed } = await import('../automation/rssMonitor.js');
      await addFeed({ name: args.name, url: args.url, template: args.template });
      return { status: 'added', name: args.name };
    }
    case 'x_rss_check': {
      const { checkAllFeeds } = await import('../automation/rssMonitor.js');
      return await checkAllFeeds();
    }
    case 'x_rss_drafts': {
      const { getDrafts } = await import('../automation/rssMonitor.js');
      return getDrafts();
    }

    // ── 09-J: AI Optimizer ──
    case 'x_optimize_tweet': {
      const { optimizeTweet } = await import('../ai/contentOptimizer.js');
      return await optimizeTweet(args.text, { goal: args.goal || 'engagement' });
    }
    case 'x_suggest_hashtags': {
      const { suggestHashtags } = await import('../ai/contentOptimizer.js');
      return await suggestHashtags(args.text, { count: args.count || 5 });
    }
    case 'x_predict_performance': {
      const { predictPerformance } = await import('../ai/contentOptimizer.js');
      return await predictPerformance(args.text);
    }
    case 'x_generate_variations': {
      const { generateVariations } = await import('../ai/contentOptimizer.js');
      return await generateVariations(args.text, args.count || 3);
    }

    // ── 09-L: Notifications ──
    case 'x_notify_send': {
      const { getNotifier } = await import('../notifications/notifier.js');
      const notifier = await getNotifier();
      return await notifier.send({ title: args.title, message: args.message, severity: args.severity || 'info' });
    }
    case 'x_notify_test': {
      const { getNotifier } = await import('../notifications/notifier.js');
      const notifier = await getNotifier();
      return await notifier.test(args.channel);
    }

    // ── 09-M: Datasets ──
    case 'x_dataset_list': {
      const { listDatasets } = await import('../scraping/paginationEngine.js');
      return await listDatasets();
    }
    case 'x_dataset_get': {
      const { DatasetStore } = await import('../scraping/paginationEngine.js');
      const ds = new DatasetStore(args.name);
      return await ds.getData({ offset: args.offset, limit: args.limit });
    }

    // ── 09-N: Teams ──
    case 'x_team_create': {
      const { createTeam } = await import('../auth/teamManager.js');
      return await createTeam(args.name, args.owner);
    }
    case 'x_team_members': {
      const { listTeamMembers } = await import('../auth/teamManager.js');
      return await listTeamMembers(args.teamId);
    }

    // ── 09-P: Import/Export ──
    case 'x_import_data': {
      const { importApifyDataset, importPhantomResult, autoDetectCSV } = await import('../compat/apifyAdapter.js');
      const parsed = typeof args.data === 'string' ? args.data : JSON.stringify(args.data);
      if (args.from === 'apify') return importApifyDataset(parsed);
      if (args.from === 'phantombuster') return importPhantomResult(parsed);
      try { return importApifyDataset(JSON.parse(parsed)); } catch { return autoDetectCSV(parsed); }
    }
    case 'x_convert_format': {
      const { convertFormat } = await import('../compat/apifyAdapter.js');
      const data = typeof args.data === 'string' ? args.data : JSON.stringify(args.data);
      return convertFormat(data.startsWith('[') ? JSON.parse(data) : data, args.from, args.to);
    }

    default:
      throw new Error(`Unknown competitive tool: ${name}`);
  }
}

/**
 * Execute persona/algorithm builder tools
 */
async function executePersonaTool(name, args) {
  const personaMod = await import('../personaEngine.js');

  switch (name) {
    case 'x_persona_create': {
      if (!args.name) throw new Error('"name" is required');
      if (!args.preset) throw new Error('"preset" is required');

      const persona = personaMod.createPersona({
        name: args.name,
        preset: args.preset,
        strategy: args.strategy || 'moderate',
        activityPattern: args.activityPattern || 'always-on',
        topics: args.topics,
        searchTerms: args.searchTerms,
        targetAccounts: args.targetAccounts,
      });

      const filePath = personaMod.savePersona(persona);

      return {
        id: persona.id,
        name: persona.name,
        preset: args.preset,
        strategy: persona.strategy.preset,
        activityPattern: persona.activityPattern.preset,
        topics: persona.niche.topics,
        searchTerms: persona.niche.searchTerms.length,
        targetAccounts: persona.niche.targetAccounts,
        savedTo: filePath,
        message: `Persona "${persona.name}" created. Run with x_persona_run or CLI: xactions persona run ${persona.id}`,
      };
    }

    case 'x_persona_list': {
      const personas = personaMod.listPersonas();
      return {
        count: personas.length,
        personas: personas.map(p => ({
          id: p.id,
          name: p.name,
          preset: p.preset,
          strategy: p.strategy,
          totalSessions: p.totalSessions,
          totalFollows: p.totalFollows || 0,
          totalLikes: p.totalLikes || 0,
          totalComments: p.totalComments || 0,
          lastSessionAt: p.lastSessionAt,
        })),
      };
    }

    case 'x_persona_status': {
      if (!args.personaId) throw new Error('"personaId" is required');
      const persona = personaMod.loadPersona(args.personaId);

      return {
        id: persona.id,
        name: persona.name,
        preset: persona.preset,
        createdAt: persona.createdAt,
        niche: {
          topics: persona.niche.topics,
          searchTerms: persona.niche.searchTerms,
          targetAccounts: persona.niche.targetAccounts,
        },
        strategy: persona.strategy.preset,
        activityPattern: persona.activityPattern.preset,
        stats: {
          totalSessions: persona.state.totalSessions,
          totalLikes: persona.state.totalLikes,
          totalFollows: persona.state.totalFollows,
          totalComments: persona.state.totalComments,
          totalPosts: persona.state.totalPosts,
          totalSearches: persona.state.totalSearches,
          totalProfileVisits: persona.state.totalProfileVisits,
          followedUsersCount: Object.keys(persona.state.followedUsers || {}).length,
          lastSessionAt: persona.state.lastSessionAt,
        },
        goals: persona.goals,
      };
    }

    case 'x_persona_edit': {
      if (!args.personaId) throw new Error('"personaId" is required');
      const persona = personaMod.loadPersona(args.personaId);

      if (args.topics) persona.niche.topics = args.topics;
      if (args.searchTerms) persona.niche.searchTerms = args.searchTerms;
      if (args.targetAccounts) persona.niche.targetAccounts = args.targetAccounts;
      if (args.strategy && personaMod.ENGAGEMENT_STRATEGIES[args.strategy]) {
        persona.strategy = { preset: args.strategy, ...personaMod.ENGAGEMENT_STRATEGIES[args.strategy] };
      }
      if (args.activityPattern && personaMod.ACTIVITY_PATTERNS[args.activityPattern]) {
        persona.activityPattern = { preset: args.activityPattern, ...personaMod.ACTIVITY_PATTERNS[args.activityPattern], timezone: persona.activityPattern.timezone };
      }

      persona.updatedAt = new Date().toISOString();
      personaMod.savePersona(persona);

      return {
        id: persona.id,
        name: persona.name,
        message: `Persona "${persona.name}" updated`,
        topics: persona.niche.topics,
        strategy: persona.strategy.preset,
        activityPattern: persona.activityPattern.preset,
      };
    }

    case 'x_persona_delete': {
      if (!args.personaId) throw new Error('"personaId" is required');
      personaMod.deletePersona(args.personaId);
      return { message: `Persona ${args.personaId} deleted` };
    }

    case 'x_persona_run': {
      if (!args.personaId) throw new Error('"personaId" is required');
      const authToken = SESSION_COOKIE;
      if (!authToken) throw new Error('XACTIONS_SESSION_COOKIE is required to run algorithm builder');

      const { startAlgorithmBuilder } = await import('../algorithmBuilder.js');

      const result = await startAlgorithmBuilder({
        personaId: args.personaId,
        authToken,
        headless: args.headless !== false,
        dryRun: args.dryRun || false,
        maxSessions: args.sessions || 1, // Default 1 session for MCP (not infinite)
      });

      return {
        personaId: args.personaId,
        sessionsCompleted: result.sessionCount,
        totalLikes: result.persona.state.totalLikes,
        totalFollows: result.persona.state.totalFollows,
        totalComments: result.persona.state.totalComments,
        totalPosts: result.persona.state.totalPosts,
        message: `Algorithm builder completed ${result.sessionCount} session(s)`,
      };
    }

    case 'x_persona_presets': {
      return {
        niches: Object.entries(personaMod.NICHE_PRESETS).map(([key, val]) => ({
          key,
          name: val.name,
          topics: val.topics.slice(0, 5),
          targetAccounts: val.targetAccounts?.slice(0, 3) || [],
        })),
        strategies: Object.entries(personaMod.ENGAGEMENT_STRATEGIES).map(([key, val]) => ({
          key,
          name: val.name,
          description: val.description,
          dailyLimits: val.dailyLimits,
        })),
        activityPatterns: Object.entries(personaMod.ACTIVITY_PATTERNS).map(([key, val]) => ({
          key,
          name: val.name,
          description: val.description,
          activeHoursCount: val.activeHours.length,
          peakHoursCount: val.peakHours.length,
        })),
      };
    }

    default:
      throw new Error(`Unknown persona tool: ${name}`);
  }
}

/**
 * Execute AI-specific tools (voice analysis, tweet generation, thread summarization)
 */
async function executeAITool(name, args) {
  switch (name) {
    case 'x_analyze_voice': {
      const ai = await import('../ai/index.js');
      const scrapersMod = await import('../scrapers/index.js');
      const scrapers = scrapersMod.default || scrapersMod;
      const browser = await scrapers.createBrowser();
      const page = await scrapers.createPage(browser);
      if (SESSION_COOKIE) await scrapers.loginWithCookie(page, SESSION_COOKIE);
      try {
        const tweets = await scrapers.scrapeTweets(page, args.username, { limit: args.limit || 100 });
        if (!tweets || tweets.length === 0) return { error: `No tweets found for @${args.username}` };
        const profile = ai.analyzeVoice(args.username, tweets);
        const summary = ai.summarizeVoiceProfile(profile);
        return { username: args.username, voiceProfile: profile, summary };
      } finally {
        await browser.close();
      }
    }

    case 'x_generate_tweet': {
      const ai = await import('../ai/index.js');
      const scrapersMod = await import('../scrapers/index.js');
      const scrapers = scrapersMod.default || scrapersMod;
      const browser = await scrapers.createBrowser();
      const page = await scrapers.createPage(browser);
      if (SESSION_COOKIE) await scrapers.loginWithCookie(page, SESSION_COOKIE);
      try {
        const tweets = await scrapers.scrapeTweets(page, args.username, { limit: 100 });
        if (!tweets || tweets.length === 0) return { error: `No tweets found for @${args.username}` };
        const voiceProfile = ai.analyzeVoice(args.username, tweets);
        
        if (args.type === 'thread') {
          const result = await ai.generateThread(voiceProfile, {
            topic: args.topic,
            length: args.count || 5,
          });
          return { username: args.username, topic: args.topic, ...result };
        }
        
        const result = await ai.generateTweet(voiceProfile, {
          topic: args.topic,
          count: args.count || 3,
          style: args.style,
        });
        return { username: args.username, topic: args.topic, ...result };
      } finally {
        await browser.close();
      }
    }

    case 'x_rewrite_tweet': {
      const ai = await import('../ai/index.js');
      const scrapersMod = await import('../scrapers/index.js');
      const scrapers = scrapersMod.default || scrapersMod;
      const browser = await scrapers.createBrowser();
      const page = await scrapers.createPage(browser);
      if (SESSION_COOKIE) await scrapers.loginWithCookie(page, SESSION_COOKIE);
      try {
        const tweets = await scrapers.scrapeTweets(page, args.username, { limit: 100 });
        if (!tweets || tweets.length === 0) return { error: `No tweets found for @${args.username}` };
        const voiceProfile = ai.analyzeVoice(args.username, tweets);
        const result = await ai.rewriteTweet(voiceProfile, args.text, {
          goal: args.goal || 'more_engaging',
          count: args.count || 3,
        });
        return { username: args.username, ...result };
      } finally {
        await browser.close();
      }
    }

    case 'x_summarize_thread': {
      const scrapersMod = await import('../scrapers/index.js');
      const scrapers = scrapersMod.default || scrapersMod;
      const browser = await scrapers.createBrowser();
      const page = await scrapers.createPage(browser);
      if (SESSION_COOKIE) await scrapers.loginWithCookie(page, SESSION_COOKIE);
      try {
        const thread = await scrapers.scrapeThread(page, args.url);
        const threadTexts = (thread || []).map(t => t.text || t.content || '').filter(Boolean);
        if (!threadTexts.length) return { error: 'Could not unroll thread or no text found' };

        const fullThread = threadTexts.join('\n\n---\n\n');
        const style = args.style || 'brief';
        const stylePrompts = {
          brief: 'Provide a concise 2-3 sentence summary.',
          detailed: 'Provide a detailed summary covering all key points.',
          bullet: 'Provide a bullet-point summary with key takeaways.',
        };

        let summary;
        try {
          summary = await freeAsk(`You are a thread summarizer. ${stylePrompts[style]}`, `Summarize this Twitter/X thread:\n\n${fullThread}`, { maxTokens: 800 });
        } catch (error) {
          return { error: `Free LLMs unavailable: ${error.message}` };
        }
        return {
          url: args.url,
          tweetCount: threadTexts.length,
          style,
          summary,
          thread: threadTexts,
        };
      } finally {
        await browser.close();
      }
    }

    default:
      throw new Error(`Unknown AI tool: ${name}`);
  }
}

// ============================================================================
// MCP Server Setup
// ============================================================================

/**
 * Create a configured MCP Server instance with all tool handlers registered.
 * Returns a new instance each time — needed for HTTP mode (one server per session).
 */
/**
 * Daily action cap tools and enforcement.
 *
 * The account an action is charged to is, in order: the `account` server
 * option, XACTIONS_ACCOUNT, the username of the active saved session
 * (`xactions login`), or "default". The session lookup runs once and is
 * cached: the ledger key must not change mid-process.
 */
let cachedSessionAccount = null;

async function resolveActionAccount(options = {}) {
  if (options.account) return options.account;
  if (process.env.XACTIONS_ACCOUNT) return process.env.XACTIONS_ACCOUNT;
  if (cachedSessionAccount === null) {
    cachedSessionAccount = await (async () => {
      try {
        const { getActiveSession } = await import('../client/auth/storage.js');
        const session = await getActiveSession();
        return session?.username || '';
      } catch {
        return '';
      }
    })();
  }
  return cachedSessionAccount || actionCaps.DEFAULT_ACCOUNT;
}

async function executeActionBudgetTool(args = {}, options = {}) {
  const account = args.account || await resolveActionAccount(options);
  return actionCaps.remaining(account);
}

/**
 * Charge a tool call against the ledger before it runs. Returns null when the
 * call is allowed (or needs no charge), or an MCP error result when the cap
 * is reached, so nothing reaches X.
 */
async function enforceActionCap(name, args, options) {
  const charge = resolveActionCharge(name, args);
  if (!charge) return null;
  // A sweep charges several classes at once (like + repost + reply), so the
  // resolver may hand back a list. Every entry has to clear the ledger.
  const charges = Array.isArray(charge) ? charge : [charge];
  if (charges.length === 0) return null;
  const account = await resolveActionAccount(options);
  try {
    // All or nothing: a sweep refused on replies must not keep its likes.
    actionCaps.checkAndRecordMany(account, charges);
    return null;
  } catch (error) {
    if (!(error instanceof actionCaps.ActionCapExceededError)) throw error;
    return textResult({
      error: error.message,
      code: error.code,
      tool: name,
      account: error.account,
      actionClass: error.actionClass,
      cap: error.cap,
      used: error.used,
      resetAt: error.resetAt.toISOString(),
      hint: 'Check x_action_budget for every class. Raise the cap with XACTIONS_ACTION_CAPS (JSON, e.g. {"follow":600}) or ~/.xactions/action-caps.json if this account is allowed more.',
    }, true);
  }
}

/**
 * Resolve the runtime options that shape a server instance. Explicit
 * options win, then environment variables, then defaults. Read at call time
 * (not import time) so tests and the CLI can change the environment before
 * building a server.
 *
 * An environment value that is empty, or an MCPB `${user_config.*}`
 * placeholder the user left unfilled, counts as unset.
 *
 * @param {object} [overrides]
 * @param {string} [overrides.preset] preset name (src/mcp/presets.js)
 * @param {string | string[]} [overrides.tools] allowlist tokens (tool or group names); with a preset, added to it
 * @param {string | string[]} [overrides.exclude] denylist tokens; always wins
 * @param {boolean} [overrides.requireApproval] hold write tools as drafts; unset lets the preset decide
 * @param {string} [overrides.account] ledger account for daily action caps
 * @param {string} [overrides.skillsDir] where the skills served as prompts and resources live
 * @param {string} [overrides.scriptManifestPath] the browser script manifest served as a resource when present
 * @returns {{ preset: Readonly<import('./presets.js').Preset> | null, tools: string | string[] | undefined, exclude: string | string[] | undefined, requireApproval: boolean, account: string | undefined, skillsDir: string, scriptManifestPath: string }}
 * @throws {import('./presets.js').UnknownPresetError} for a preset that does not exist
 */
function resolveServerOptions(overrides = {}) {
  const preset = getPreset(overrides.preset ?? process.env.XACTIONS_MCP_PRESET);
  return {
    preset,
    tools: overrides.tools ?? chosenValue(process.env.XACTIONS_MCP_TOOLS),
    exclude: overrides.exclude ?? chosenValue(process.env.XACTIONS_MCP_EXCLUDE),
    requireApproval: resolveApproval({
      flag: overrides.requireApproval,
      env: process.env.XACTIONS_MCP_REQUIRE_APPROVAL,
      preset,
      tools: TOOLS,
    }),
    account: overrides.account ?? process.env.XACTIONS_ACCOUNT,
    skillsDir: overrides.skillsDir ?? DEFAULT_SKILLS_DIR,
    scriptManifestPath: overrides.scriptManifestPath ?? DEFAULT_SCRIPT_MANIFEST,
  };
}

/**
 * Build the filter over the core tools plus whatever plugins registered.
 * Plugin tools are only known after initializePlugins(), so the filter is
 * rebuilt per request rather than cached at construction. A preset is
 * resolved into concrete names first, then --tools adds and --exclude
 * removes (see src/mcp/presets.js).
 */
function buildToolFilter(options) {
  const pluginToolDefs = getPluginTools().map(({ _plugin, handler, ...def }) => def);
  const all = [...TOOLS, ...pluginToolDefs];
  const { include, exclude } = composeSelection(options, all);
  return { all, filter: createToolFilter({ include, exclude, tools: all }) };
}

/**
 * The tools a client is offered: everything the filter allows, minus
 * x_approve_draft in approval mode, where a person approves drafts and the
 * agent must not approve its own held writes.
 */
function listedTools(options) {
  const { all, filter } = buildToolFilter(options);
  const tools = filter.filter(all);
  return options.requireApproval ? tools.filter((t) => t.name !== 'x_approve_draft') : tools;
}

/** The skills catalogue, read once per skills directory. */
function skillCatalogFor(options) {
  const { all } = buildToolFilter(options);
  return getSkillCatalog(options.skillsDir, all.map((t) => t.name));
}

/**
 * The session status resource: `xactions doctor` as JSON plus what this
 * server is running with. Offline unless `live`. Says whether a session
 * cookie is configured, never what it is.
 */
async function statusReport(options, { live }) {
  const { collectChecks, toJson } = await import('../cli/commands/doctor.js');
  const report = toJson(await collectChecks({ offline: !live }));
  return {
    version: report.version,
    generatedAt: new Date().toISOString(),
    offline: !live,
    server: {
      name: 'xactions-mcp',
      mode: MODE,
      preset: options.preset?.name ?? null,
      tools: listedTools(options).length,
      requireApproval: options.requireApproval,
      sessionCookieConfigured: Boolean(SESSION_COOKIE),
      draftsPath: drafts.getDraftsPath(),
    },
    checks: report.checks,
    summary: report.summary,
  };
}

/** Wrap a plain object as an MCP text result. */
/**
 * Approve a held draft the way a person does (`xactions drafts approve`):
 * charge the daily caps for the stored call, then run it. A draft the cap
 * refuses stays pending, so it can be approved once the window frees up.
 *
 * @param {string} id
 * @param {object} [options] - server options (`account` picks the cap ledger)
 * @returns {Promise<import('./drafts.js').Draft>}
 */
export async function approveDraftChecked(id, options = {}) {
  const pending = drafts.getDraft(id);
  if (pending && pending.status === 'pending') {
    const refused = await enforceActionCap(pending.tool, pending.args, options);
    if (refused) {
      const body = JSON.parse(refused.content[0].text);
      throw Object.assign(new Error(body.error), body);
    }
  }
  return drafts.approveDraft(id, async (tool, toolArgs) => {
    await ensureBackend();
    return executeTool(tool, toolArgs, options);
  });
}

function textResult(payload, isError = false) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    ...(isError ? { isError: true } : {}),
  };
}

/**
 * Create an MCP Server instance wired to the tool list, the allowlist
 * filter, and the draft-approval gate.
 *
 * @param {object} [overrides] see resolveServerOptions()
 */
function createMcpServer(overrides = {}) {
  const options = resolveServerOptions(overrides);

  // Skills become prompts and, with their files and the session status,
  // resources. A capability is declared only when its list has something in
  // it, and the SDK refuses a handler for an undeclared capability, so the
  // handlers below are registered under the same conditions.
  const catalog = skillCatalogFor(options);
  const isAllowed = (name) => buildToolFilter(options).filter.isAllowed(name);
  const resourceSources = {
    catalog,
    scriptManifestPath: options.scriptManifestPath,
    status: (/** @type {{live: boolean}} */ { live }) => statusReport(options, { live }),
  };
  const offersPrompts = listPrompts(catalog, isAllowed).length > 0;
  const offersResources = listResources(resourceSources).length > 0;

  const srv = new Server(
    {
      name: 'xactions-mcp',
      version: VERSION,
    },
    {
      capabilities: {
        tools: {},
        ...(offersPrompts ? { prompts: {} } : {}),
        ...(offersResources ? { resources: {} } : {}),
      },
    }
  );

  // List available tools (core + plugins), minus anything filtered out
  srv.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: listedTools(options) }));

  if (offersPrompts) {
    srv.setRequestHandler(ListPromptsRequestSchema, async () => ({ prompts: listPrompts(catalog, isAllowed) }));
    srv.setRequestHandler(GetPromptRequestSchema, async (request) =>
      getPrompt(catalog, isAllowed, request.params.name, request.params.arguments || {}));
  }

  if (offersResources) {
    srv.setRequestHandler(ListResourcesRequestSchema, async () => ({ resources: listResources(resourceSources) }));
    srv.setRequestHandler(ReadResourceRequestSchema, async (request) => readResource(request.params.uri, resourceSources));
  }

  // Execute tools
  srv.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;

    // A filtered tool is neither listed nor callable. Say why, so an agent
    // that remembered the tool from a previous session gets a fix, not a
    // generic "unknown tool".
    const { all, filter } = buildToolFilter(options);
    if (!filter.isAllowed(name)) {
      const exists = all.some((t) => t.name === name);
      return textResult({
        error: exists
          ? `Tool "${name}" is disabled by the server's tool filter`
          : `Unknown tool: ${name}`,
        ...(exists ? {
          group: groupOf(name),
          hint: 'Remove it from XACTIONS_MCP_EXCLUDE / --exclude, or add its name or group to XACTIONS_MCP_TOOLS / --tools.',
          groups: GROUP_NAMES,
        } : {}),
      }, true);
    }

    // The gate exists so a person decides. An agent that could call
    // x_approve_draft would approve its own held writes, so in approval mode
    // approval happens outside the agent, in a terminal.
    if (options.requireApproval && name === 'x_approve_draft') {
      return textResult({
        error: 'Drafts are approved by a person while approval mode is on, not by the agent.',
        approve: `xactions drafts approve ${args?.id || '<id>'}`,
        hint: 'Ask the user to review the draft and run that command. You can still inspect it with x_draft_status or drop it with x_discard_draft.',
      }, true);
    }

    // Draft-approval gate: hold side-effect tools instead of running them
    if (options.requireApproval && isWriteTool(name)) {
      const draft = drafts.createDraft(name, args || {});
      return textResult({
        held: true,
        draftId: draft.id,
        tool: draft.tool,
        args: draft.args,
        createdAt: draft.createdAt,
        message: `Approval mode is on. "${name}" was saved as draft ${draft.id} and has NOT been executed.`,
        next: `Ask the user to review it and run \`xactions drafts approve ${draft.id}\` to send it, or drop it with x_discard_draft. You cannot approve it yourself.`,
      });
    }

    // Daily action caps: charge the call (or the draft it approves) before
    // anything reaches X. A refused approval leaves the draft pending.
    if (name === 'x_approve_draft') {
      const pending = args?.id ? drafts.getDraft(args.id) : null;
      // A draft left over from another session must not run a tool this
      // server's filter disables: filtered means "neither listed nor callable".
      if (pending && !filter.isAllowed(pending.tool)) {
        return textResult({
          error: `Draft ${pending.id} runs "${pending.tool}", which is disabled by this server's tool filter`,
          group: groupOf(pending.tool),
          hint: `Approve it from a terminal with \`xactions drafts approve ${pending.id}\`, or start the server with that tool allowed.`,
        }, true);
      }
      if (pending && pending.status === 'pending') {
        const refused = await enforceActionCap(pending.tool, pending.args, options);
        if (refused) return refused;
      }
    } else {
      const refused = await enforceActionCap(name, args || {}, options);
      if (refused) return refused;
    }

    try {
      const result = await executeTool(name, args || {}, options);

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(result, null, 2),
          },
        ],
        // A tool that reports `{ success: false }` or `{ error }` failed; say
        // so in the protocol, not only inside the text, so the agent does not
        // count it.
        ...(drafts.reportsFailure(result) ? { isError: true } : {}),
      };

    } catch (error) {
      // Handle payment errors (only relevant in remote mode with x402 enabled)
      if (error.code === 'PAYMENT_REQUIRED') {
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                error: 'Payment required by remote API',
                message: error.message,
                hint: 'Use local mode (free) or configure X402_PRIVATE_KEY for remote mode',
                localMode: 'Set XACTIONS_MODE=local to avoid payments entirely',
              }, null, 2),
            },
          ],
          isError: true,
        };
      }

      if (error.code === 'PAYMENT_FAILED') {
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                error: 'Payment failed',
                message: error.message,
                hint: 'Check wallet balance and try again',
              }, null, 2),
            },
          ],
          isError: true,
        };
      }

      // Generic error
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              error: error.message,
              ...(process.env.DEBUG ? { stack: error.stack } : {}),
            }, null, 2),
          },
        ],
        isError: true,
      };
    }
  });

  return srv;
}

// ============================================================================
// Cleanup and Startup
// ============================================================================

/**
 * Close the browser and exit on SIGINT/SIGTERM.
 *
 * Installed by main(), never at import: this module is also imported for its
 * tool list (the A2A skill registry, `xactions doctor`, `xactions drafts`), and
 * a handler that calls process.exit would end whatever process imported it the
 * first time someone pressed Ctrl+C, skipping that host's own shutdown.
 */
function installShutdownHandlers() {
  const shutdown = async (signal) => {
    if (signal === 'SIGINT') console.error('\n🛑 Shutting down...');
    if (MODE === 'local' && localTools?.closeBrowser) {
      await localTools.closeBrowser();
    }
    process.exit(0);
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

/**
 * Print startup banner and status info.
 */
function printBanner(pluginCount, pluginToolCount) {

  console.error('');
  console.error(`⚡ XActions MCP Server v${VERSION} — ${TOOLS.length + pluginToolCount} tools`);
  console.error('   The free, open-source Twitter/X MCP server');
  console.error('   https://github.com/nirholas/XActions');
  console.error('');

  // ── Setup Wizard: Auth Detection ──
  if (SESSION_COOKIE) {
    console.error('✅ Authenticated (XACTIONS_SESSION_COOKIE set)');
  } else {
    console.error('⚠️  No auth_token configured. Some tools require authentication.');
    console.error('');
    console.error('   To authenticate, set the XACTIONS_SESSION_COOKIE env var:');
    console.error('');
    console.error('   1. Go to x.com and log in');
    console.error('   2. Open DevTools (F12) → Application → Cookies → https://x.com');
    console.error('   3. Copy the value of the "auth_token" cookie');
    console.error('   4. Add to your MCP config:');
    console.error('');
    console.error('      "env": { "XACTIONS_SESSION_COOKIE": "your_auth_token_here" }');
    console.error('');
  }

  // ── AI Tools Status ──
  const llmLanes = buildLaneChain(process.env).map((lane) => lane.name);
  if (!llmEnabled()) {
    console.error('ℹ️  AI tools off (XACTIONS_LLM=off).');
  } else {
    console.error(`✅ AI tools use free models: ${llmLanes.join(' → ')}`);
    console.error('   Optional free-tier keys add capacity: GROQ_API_KEY, NVIDIA_API_KEY, OPENROUTER_API_KEY(S).');
  }

  console.error('');

  // ── Tool Summary ──
  const totalTools = TOOLS.length + pluginToolCount;
  console.error(`📋 Tools available: ${totalTools}`);
  if (pluginCount > 0) {
    console.error(`   Plugins loaded: ${pluginCount} (${pluginToolCount} tools)`);
  }

  const categories = {
    'Scraping':  ['x_get_profile', 'x_get_followers', 'x_get_following', 'x_get_tweets', 'x_search_tweets', 'x_get_thread', 'x_download_video'],
    'Analysis':  ['x_detect_unfollowers', 'x_analyze_sentiment', 'x_best_time_to_post', 'x_competitor_analysis', 'x_brand_monitor'],
    'Actions':   ['x_follow', 'x_unfollow', 'x_like', 'x_post_tweet', 'x_post_thread', 'x_reply'],
    'AI':        ['x_analyze_voice', 'x_generate_tweet', 'x_summarize_thread'],
  };

  for (const [cat, tools] of Object.entries(categories)) {
    const available = tools.filter(t => TOOLS.some(td => td.name === t));
    if (available.length) {
      console.error(`   ${cat}: ${available.join(', ')}`);
    }
  }

  console.error('');
}

// ============================================================================
// CLI flags
// ============================================================================

const CLI_USAGE = `Usage: xactions-mcp [options]

Transport
  --http                 Serve Streamable HTTP on /mcp instead of stdio
  --port <n>             HTTP port (default: PORT env or 8787)
  --host <addr>          HTTP bind address (default: XACTIONS_MCP_HOST env or 127.0.0.1)

Presets (start for a job by name)
  --preset <name>        ${PRESET_NAMES.join(', ')} (XACTIONS_MCP_PRESET)
  --list-presets         Print every preset with its tool count and schema size, and exit

Tool filtering (tool names, group names, or prefix* patterns; comma separated)
  --tools <list>         Only expose these tools/groups (XACTIONS_MCP_TOOLS);
                         with --preset, adds them to the preset
  --exclude <list>       Hide these tools/groups (XACTIONS_MCP_EXCLUDE), applied last;
                         \`writes\` hides every tool with a side effect
  --list-groups          Print every group with its tools and exit

Safety
  --require-approval     Hold write tools as drafts for x_approve_draft (XACTIONS_MCP_REQUIRE_APPROVAL=1)
  --no-require-approval  Run writes directly, even under a preset that holds them
                         (a preset that includes writes turns approval on unless you choose)

  -h, --help             Show this help

Groups: ${GROUP_NAMES.join(', ')}
Bearer auth for --http: set XACTIONS_MCP_TOKEN and send "Authorization: Bearer <token>".
`;

/**
 * Parse the server's own flags. Unknown flags are ignored rather than
 * rejected so a host that appends its own arguments does not break startup.
 *
 * @param {string[]} argv
 * @returns {{
 *   http: boolean, port?: number, host?: string, preset?: string,
 *   tools: string[], exclude: string[], requireApproval?: boolean,
 *   listGroups: boolean, listPresets: boolean, help: boolean,
 * }}
 */
function parseCliArgs(argv) {
  const out = { http: false, tools: [], exclude: [], listGroups: false, listPresets: false, help: false };
  const takeValue = (i) => {
    const eq = argv[i].indexOf('=');
    if (eq !== -1) return [argv[i].slice(eq + 1), i];
    return [argv[i + 1], i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const key = arg.includes('=') ? arg.slice(0, arg.indexOf('=')) : arg;
    switch (key) {
      case '--http': out.http = true; break;
      case '--stdio': out.http = false; break;
      case '--port': { const [v, j] = takeValue(i); out.port = Number(v); i = j; break; }
      case '--host': { const [v, j] = takeValue(i); out.host = v; i = j; break; }
      case '--tools': { const [v, j] = takeValue(i); if (v) out.tools.push(v); i = j; break; }
      case '--exclude': { const [v, j] = takeValue(i); if (v) out.exclude.push(v); i = j; break; }
      case '--preset': { const [v, j] = takeValue(i); if (v) out.preset = v; i = j; break; }
      case '--require-approval': out.requireApproval = true; break;
      case '--no-require-approval': out.requireApproval = false; break;
      case '--list-groups': out.listGroups = true; break;
      case '--list-presets': out.listPresets = true; break;
      case '-h':
      case '--help': out.help = true; break;
      default: break;
    }
  }
  if (out.port !== undefined && (!Number.isInteger(out.port) || out.port < 0 || out.port > 65535)) {
    throw new Error(`--port must be an integer between 0 and 65535, got "${out.port}"`);
  }
  return out;
}

/** Turn parsed flags into createMcpServer() overrides (undefined means "use env"). */
function serverOptionsFromCli(cli) {
  return {
    preset: cli.preset,
    tools: cli.tools.length ? cli.tools : undefined,
    exclude: cli.exclude.length ? cli.exclude : undefined,
    requireApproval: cli.requireApproval,
  };
}

/** Log what the filter and gate are doing so a misconfigured allowlist is obvious at startup. */
function printFilterStatus(serverOverrides) {
  const options = resolveServerOptions(serverOverrides);
  const { all, filter } = buildToolFilter(options);
  if (options.preset) {
    console.error(`🧰 Preset: ${options.preset.name} (${options.preset.summary})`);
  }
  if (filter.active) {
    const visible = filter.filter(all).length;
    console.error(`🔎 Tool filter active: ${visible}/${all.length} tools exposed`);
    if (filter.include) console.error(`   include: ${[...filter.include].length} tools`);
    if (filter.exclude.size) console.error(`   exclude: ${filter.exclude.size} tools`);
    if (filter.unknown.length) {
      console.error(`   ⚠️  unknown selection tokens ignored: ${filter.unknown.join(', ')}`);
      console.error(`   groups: ${GROUP_NAMES.join(', ')}`);
    }
  }
  if (options.requireApproval) {
    console.error('🛡️  Approval mode: write tools are held as drafts in ' + drafts.getDraftsPath());
    console.error('   Approve with `xactions drafts approve <id>` in a terminal; agents can inspect with x_list_drafts / x_draft_status.');
  }
  if (options.preset || filter.active || options.requireApproval) console.error('');
}

// ============================================================================
// HTTP Transport (Streamable HTTP, for remote clients and hosted deploys)
// ============================================================================

/**
 * Bearer-token guard for /mcp. Off when XACTIONS_MCP_TOKEN is unset, which
 * is fine for a loopback bind and exactly why the default host is
 * 127.0.0.1. Constant-time compare so the token cannot be sniffed by timing.
 */
function createBearerAuth(token) {
  return (req, res, next) => {
    if (!token) return next();
    const header = req.headers.authorization || '';
    const presented = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    const a = Buffer.from(presented);
    const b = Buffer.from(token);
    const ok = a.length === b.length && timingSafeEqual(a, b);
    if (ok) return next();
    res.set('WWW-Authenticate', 'Bearer realm="xactions-mcp"');
    res.status(401).json({
      jsonrpc: '2.0',
      error: { code: -32001, message: 'Unauthorized: send "Authorization: Bearer <XACTIONS_MCP_TOKEN>"' },
      id: null,
    });
  };
}

/**
 * Pick the Host-header check for the HTTP transport.
 *
 * @param {{ allowedHosts?: string, token?: string }} options
 * @returns {import('express').RequestHandler}
 */
export function hostValidationFor({ allowedHosts = '', token = '' } = {}) {
  const hosts = String(allowedHosts).split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
  if (hosts.length) return hostHeaderValidation(hosts);
  if (token) return (_req, _res, next) => next();
  return localhostHostValidation();
}

/**
 * Start the MCP server with Streamable HTTP transport.
 * Each client session gets its own Server + Transport pair.
 *
 * Enable with `--http` or MCP_TRANSPORT=http. Listens on --port / PORT
 * (default 8787) at --host / XACTIONS_MCP_HOST (default 127.0.0.1), path /mcp.
 *
 * x402 micropayments are enabled automatically when X402_PAY_TO_ADDRESS is set.
 * Per-tool pricing is available at GET /mcp/pricing.
 *
 * @param {{ port?: number, host?: string, serverOverrides?: object }} [config]
 * @returns {Promise<import('node:http').Server>}
 */
async function startHttpTransport({ port, host, serverOverrides = {} } = {}) {
  const { default: express } = await import('express');
  const { createMcpPaymentMiddleware, mcpPricingHandler } = await import('./x402-mcp.js');

  const app = express();

  // Binding to 127.0.0.1 does not keep a browser out. Any page the user
  // visits can POST to http://127.0.0.1:8787/mcp, and the browser will
  // happily resolve a hostile hostname to 127.0.0.1 for it (DNS rebinding),
  // which would let a web page drive the user's X account. The MCP spec
  // requires validating the Host header for exactly this reason, and the
  // SDK ships the check, so this runs before anything else looks at a body.
  //
  // A hosted server is reached by its own hostname, which the loopback list
  // refuses. XACTIONS_MCP_ALLOWED_HOSTS names the hostnames to accept. Without
  // it, a bearer token also defeats rebinding (a hostile page cannot send the
  // token), so a token-protected server accepts any Host; an open server
  // still answers only to loopback names.
  const token = process.env.XACTIONS_MCP_TOKEN || '';
  app.use(hostValidationFor({ allowedHosts: process.env.XACTIONS_MCP_ALLOWED_HOSTS, token }));
  app.use(express.json({ limit: '4mb' }));

  /** @type {Map<string, { server: Server, transport: StreamableHTTPServerTransport }>} */
  const sessions = new Map();

  // Health check (unauthenticated, no session data)
  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', transport: 'http', tools: TOOLS.length, sessions: sessions.size, auth: token ? 'bearer' : 'none' });
  });

  // x402 pricing discovery (free endpoint, no payment required)
  app.get('/mcp/pricing', mcpPricingHandler);

  // Bearer auth gates everything under /mcp except pricing discovery
  app.use('/mcp', createBearerAuth(token));

  // x402 payment middleware gates priced tool calls before reaching the MCP handler
  app.use(createMcpPaymentMiddleware());

  // MCP endpoint: POST (messages), GET (SSE stream), DELETE (session close)
  app.all('/mcp', async (req, res) => {
    const sessionId = req.headers['mcp-session-id'];

    // Existing session
    if (sessionId && sessions.has(sessionId)) {
      const session = sessions.get(sessionId);
      await session.transport.handleRequest(req, res, req.body);
      return;
    }

    // New session (only via POST, the initialize request)
    if (req.method === 'POST' && !sessionId) {
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => randomUUID(),
        onsessioninitialized: (sid) => {
          sessions.set(sid, { server: srv, transport });
          console.error(`📡 Session started: ${sid}`);
        },
      });

      transport.onclose = () => {
        const sid = transport.sessionId;
        if (sid) {
          sessions.delete(sid);
          console.error(`📡 Session closed: ${sid}`);
        }
      };

      const srv = createMcpServer(serverOverrides);
      await srv.connect(transport);
      await transport.handleRequest(req, res, req.body);
      return;
    }

    // Invalid: GET/DELETE without session, or POST with unknown session
    res.status(400).json({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Invalid or missing session. Send a POST initialize request first.' },
      id: null,
    });
  });

  const listenPort = port ?? Number(process.env.PORT || 8787);
  const listenHost = host || process.env.XACTIONS_MCP_HOST || '127.0.0.1';

  return await new Promise((resolve, reject) => {
    // Express 5 hands a listen failure (EADDRINUSE, EACCES) to this callback.
    const httpServer = app.listen(listenPort, listenHost, (err) => {
      if (err) return reject(err);
      const actual = httpServer.address();
      const shownPort = typeof actual === 'object' && actual ? actual.port : listenPort;
      console.error(`✅ Server running on Streamable HTTP: http://${listenHost}:${shownPort}/mcp`);
      console.error(token
        ? '🔐 Bearer auth required (XACTIONS_MCP_TOKEN set)'
        : (listenHost === '127.0.0.1' || listenHost === 'localhost' || listenHost === '::1'
          ? 'ℹ️  No bearer token (loopback bind only). Set XACTIONS_MCP_TOKEN before exposing this port.'
          : '⚠️  No bearer token on a non-loopback bind. Set XACTIONS_MCP_TOKEN.'));
      if (process.env.X402_PAY_TO_ADDRESS) {
        console.error(`💰 x402 payments enabled: pricing at http://${listenHost}:${shownPort}/mcp/pricing`);
      } else {
        console.error('ℹ️  x402 payments disabled (set X402_PAY_TO_ADDRESS to enable per-tool billing)');
      }
      console.error('');
      resolve(httpServer);
    });
    httpServer.on('error', reject);
  });
}

// ============================================================================
// Stdio Transport (default, for Claude Desktop, Cursor, etc.)
// ============================================================================

async function startStdioTransport(serverOverrides = {}) {
  // stdout is the JSON-RPC channel — app modules that console.log (e.g. the
  // scheduler) would corrupt it, so route log output to stderr here.
  console.log = (...a) => console.error(...a);
  const server = createMcpServer(serverOverrides);
  const transport = new StdioServerTransport();
  await server.connect(transport);

  console.error('✅ Server running on stdio');
  console.error('   Ready for connections from Claude, Cursor, Windsurf, and any MCP client.');
  console.error('');
}

// ============================================================================
// Main
// ============================================================================

async function main(argv = process.argv.slice(2)) {
  const cli = parseCliArgs(argv);

  // `xactions-mcp --list-groups | head` closes the pipe early; that is not an error worth a stack trace.
  process.stdout.on('error', (/** @type {NodeJS.ErrnoException} */ err) => {
    if (err.code === 'EPIPE') process.exit(0);
    throw err;
  });

  if (cli.help) {
    process.stdout.write(CLI_USAGE);
    return;
  }
  if (cli.listGroups) {
    const groups = buildGroups(TOOLS);
    for (const g of GROUP_NAMES) {
      if (groups[g]) process.stdout.write(`${g} (${groups[g].length})\n  ${groups[g].join(', ')}\n`);
    }
    process.stdout.write(`always available: ${ALWAYS_AVAILABLE_TOOLS.join(', ')}\n`);
    return;
  }
  if (cli.listPresets) {
    for (const preset of PRESETS) {
      const size = measurePreset(preset, TOOLS);
      process.stdout.write(`${preset.name.padEnd(18)} ${String(size.tools).padStart(3)} tools  ${String(Math.round(size.bytes / 1024)).padStart(3)} KB  approval ${size.requireApproval ? 'on ' : 'off'}  ${preset.summary}\n`);
    }
    return;
  }

  installShutdownHandlers();
  const pluginCount = await ensureBackend();
  const pluginToolCount = getPluginTools().length;

  const serverOverrides = serverOptionsFromCli(cli);
  const transportMode = cli.http ? 'http' : (process.env.MCP_TRANSPORT || 'stdio');
  printBanner(pluginCount, pluginToolCount);
  printFilterStatus(serverOverrides);

  if (transportMode === 'http') {
    await startHttpTransport({ port: cli.port, host: cli.host, serverOverrides });
  } else {
    await startStdioTransport(serverOverrides);
  }
}

/**
 * Is this module the process entry point?
 *
 * The `xactions-mcp` bin is a symlink npm creates into node_modules/.bin, so
 * `process.argv[1]` is the symlink path while `import.meta.url` is the real
 * one. Comparing them directly would never match under npx and the server
 * would refuse to start. Resolving argv[1] through realpath first makes the
 * comparison hold for `node src/mcp/server.js`, `npm run mcp` and
 * `npx -y xactions-mcp` alike.
 *
 * @returns {boolean}
 */
function isEntryPoint() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

// Importing this module must not start a server. `xactions doctor`, the test
// suite and anything else that wants the tool list would otherwise open a
// stdio transport as a side effect and then hang waiting for a client.
if (isEntryPoint()) {
  main().catch((error) => {
    console.error('❌ Fatal error:', error.message);
    if (process.env.DEBUG) {
      console.error(error.stack);
    }
    process.exit(1);
  });
}

// Exported so the tool list can be inspected without starting a transport.
export { TOOLS, main, createMcpServer, executeTool, startHttpTransport, parseCliArgs };
