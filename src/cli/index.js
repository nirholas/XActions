#!/usr/bin/env node
// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * XActions CLI
 * Command-line interface for X/Twitter automation
 * 
 * @author nich (@nichxbt) - https://github.com/nirholas
 * @see https://xactions.app
 * @license Apache-2.0
 */

import { Command, Help } from 'commander';
import { VERSION } from '../version.js';
import chalk from 'chalk';
import ora from 'ora';
import inquirer from 'inquirer';
import fs from 'fs/promises';
import { mkdirSync, realpathSync } from 'node:fs';
import path from 'path';
import os from 'os';
import { fileURLToPath } from 'node:url';

import scrapers from '../scrapers/index.js';
import { registerConnectCommand } from './commands/connect.js';
import { registerDoctorCommand } from './commands/doctor.js';
import { installFailureHint, reportFatal } from './failure-hint.js';
import { registerAskCommand } from './commands/ask.js';
import { registerDownloadCommand } from './commands/download.js';
import { registerReportCommand } from './commands/report.js';
import { registerBriefCommand } from './commands/brief.js';
import { registerQuickstartCommand } from './commands/quickstart.js';
import { registerCompletionCommand } from './commands/completion.js';
import { registerEngageCommand } from './commands/engage.js';
import { registerReputationCommand } from './commands/reputation.js';
import { registerSkillsCommand } from './commands/skills.js';
import { registerDraftsCommand } from './commands/drafts.js';
import { registerOrgCommand } from './commands/org.js';
import { registerArchiveCommand } from './commands/archive.js';
import { registerXapiCommand } from './commands/xapi.js';
import { renderRootHelp } from './help-groups.js';
import { DOCKER_IMAGE, DOCKER_VOLUME, dockerMcpEntry } from './dockerImage.js';
import { createSpinner, printCompact, resolveOutputMode } from '../utils/output.js';
import { xactionsHome } from '../utils/savedSession.js';

const program = new Command();

// Config file path. XACTIONS_HOME moves it, the same as it moves the MCP
// server's session, so one variable points both lanes at the same account.
const CONFIG_DIR = xactionsHome();
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');

// ============================================================================
// Helpers
// ============================================================================

async function loadConfig() {
  try {
    const data = await fs.readFile(CONFIG_FILE, 'utf-8');
    return JSON.parse(data);
  } catch {
    return {};
  }
}

async function saveConfig(config) {
  // Holds the X auth_token: owner-only, and tightened on files an older
  // version already created world-readable.
  await fs.mkdir(CONFIG_DIR, { recursive: true, mode: 0o700 });
  await fs.writeFile(CONFIG_FILE, JSON.stringify(config, null, 2), { mode: 0o600 });
  await fs.chmod(CONFIG_FILE, 0o600);
}

/** Read all of stdin as UTF-8 text. */
async function readStdinText() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf-8');
}

/** Where the full cookie jar lives; `createHttpScraper` reads this first. */
const COOKIE_FILE = path.join(CONFIG_DIR, 'cookies.json');

/**
 * Persist an imported set of cookies through the same storage path every later
 * command reads. Writes the full jar to ~/.xactions/cookies.json (owner-only,
 * what `createHttpScraper` prefers) and mirrors auth_token + ct0 into
 * config.json (the fallback path). Returns the two tokens for reporting.
 *
 * @param {Array<{name: string, value: string, domain?: string, path?: string, secure?: boolean, httpOnly?: boolean, expires?: string|null}>} cookies
 * @returns {Promise<{authToken: string|undefined, csrfToken: string|undefined, count: number}>}
 */
async function saveImportedSession(cookies) {
  await fs.mkdir(CONFIG_DIR, { recursive: true, mode: 0o700 });
  await fs.writeFile(COOKIE_FILE, JSON.stringify(cookies, null, 2), { encoding: 'utf-8', mode: 0o600 });
  await fs.chmod(COOKIE_FILE, 0o600);

  const authToken = cookies.find((c) => c.name === 'auth_token')?.value;
  const csrfToken = cookies.find((c) => c.name === 'ct0')?.value;

  const config = await loadConfig();
  if (authToken) config.authToken = authToken;
  if (csrfToken) config.csrfToken = csrfToken;
  else delete config.csrfToken;
  await saveConfig(config);

  return { authToken, csrfToken, count: cookies.length };
}

function formatNumber(num) {
  if (typeof num === 'string') {
    num = parseFloat(num.replace(/[,K]/g, (m) => (m === 'K' ? '000' : '')));
  }
  if (num >= 1000000) return (num / 1000000).toFixed(1) + 'M';
  if (num >= 1000) return (num / 1000).toFixed(1) + 'K';
  return String(num);
}

/**
 * Load a saved cookie jar into an HTTP scraper if there is one.
 *
 * No file means a guest session, which public reads accept. A file that exists
 * but cannot be read or parsed is different: swallowing that ran the command
 * as a guest while the user believed they were signed in, so what a guest
 * cannot see was simply absent from the answer.
 *
 * @param {import('../client/index.js').Scraper} scraper
 * @param {string} cookiePath
 * @returns {Promise<boolean>} true if cookies were loaded, false if none are saved
 */
async function loadOptionalCookies(scraper, cookiePath) {
  try {
    await scraper.loadCookies(cookiePath);
    return true;
  } catch (err) {
    if (err.code === 'ENOENT') return false;
    throw new Error(`Could not load saved cookies from ${cookiePath}: ${err.message}. Fix or delete the file.`, { cause: err });
  }
}

/**
 * Build an HTTP-only Scraper, authenticated if a session cookie is saved.
 *
 * Read commands prefer this over Puppeteer. X no longer serves profile or
 * timeline content to a logged-out browser, so the DOM scrape came back empty
 * and the CLI cheerfully printed `Followers: 0` and exited 0 — the first
 * command in the README looked broken to every new user. The internal GraphQL
 * API still answers guest-token requests for public reads, is an order of
 * magnitude faster, and needs no Chromium download.
 *
 * @returns {Promise<import('../client/index.js').Scraper>}
 */
/**
 * The session from the environment as a cookie string, or null when
 * XACTIONS_SESSION_COOKIE is unset. It wins over a saved session, the rule
 * `loadSavedSession` documents for the MCP server and the browser paths, so
 * `docker run -e XACTIONS_SESSION_COOKIE ...` reads logged in with nothing
 * saved in the container.
 *
 * @returns {string|null}
 */
function envCookieString() {
  const authToken = process.env.XACTIONS_SESSION_COOKIE;
  if (!authToken) return null;
  const ct0 = process.env.XACTIONS_CSRF_TOKEN;
  return ct0 ? `auth_token=${authToken}; ct0=${ct0}` : `auth_token=${authToken}`;
}

async function createHttpScraper() {
  const { Scraper } = await import('../client/index.js');
  const scraper = new Scraper();

  const fromEnv = envCookieString();
  if (fromEnv) {
    await scraper.setCookies(fromEnv);
    return scraper;
  }

  // Prefer a full cookie jar exported from the browser — it carries ct0, which
  // X requires as a CSRF header before it will treat a session as logged in.
  try {
    await scraper.loadCookies(path.join(CONFIG_DIR, 'cookies.json'));
    return scraper;
  } catch {
    // No cookie jar saved; fall through to the values `xactions login` stores.
  }

  const config = await loadConfig();
  if (config.authToken) {
    const parts = [`auth_token=${config.authToken}`];
    if (config.csrfToken) parts.push(`ct0=${config.csrfToken}`);
    await scraper.setCookies(parts.join('; '));
  }

  return scraper;
}

/**
 * Build the low-level HTTP client the thread scraper talks through.
 *
 * Same session sources as `createHttpScraper` — the cookie jar first, then the
 * two tokens in config.json — but the thread parser lives in the http layer,
 * which takes a cookie string rather than a Scraper. Puppeteer's `thread`
 * command was replaced by this because x.com's page load never reached
 * `networkidle2`, so every run died on a 30s navigation timeout; the
 * `TweetDetail` query answers the same question in one request.
 *
 * @returns {Promise<import('../scrapers/twitter/http/client.js').TwitterHttpClient>}
 */
/**
 * Media read off a public timeline: the logged-out fallback for `media`.
 * Scans up to five times the limit in posts, since most posts carry none.
 *
 * @param {string} handle
 * @param {number} limit
 * @returns {Promise<Array<{type: string, url: string, tweetUrl: string, altText?: string}>>}
 */
async function mediaFromTimeline(handle, limit) {
  const scraper = await createHttpScraper();
  const media = [];
  for await (const tweet of scraper.getTweets(handle, Math.max(limit * 5, 40))) {
    const tweetUrl = `https://x.com/${handle}/status/${tweet.id}`;
    for (const photo of tweet.photos || []) {
      media.push({ type: 'photo', url: photo.url, tweetUrl, altText: photo.alt || undefined });
    }
    for (const video of tweet.videos || []) {
      if (video.url) media.push({ type: 'video', url: video.url, tweetUrl });
    }
    if (media.length >= limit) break;
  }
  return media.slice(0, limit);
}

async function createTwitterHttpClient() {
  const { TwitterHttpClient } = await import('../scrapers/twitter/http/client.js');
  const cookies = await loadSavedCookieString();
  return cookies ? new TwitterHttpClient({ cookies }) : new TwitterHttpClient();
}

/**
 * The session as a `name=value; ...` cookie string, or null when there is
 * none: XACTIONS_SESSION_COOKIE first, then the cookie jar, then the two
 * tokens `xactions login` stores.
 *
 * @returns {Promise<string|null>}
 */
async function loadSavedCookieString() {
  const fromEnv = envCookieString();
  if (fromEnv) return fromEnv;

  try {
    const jar = JSON.parse(await fs.readFile(COOKIE_FILE, 'utf-8'));
    const cookies = (Array.isArray(jar) ? jar : jar.cookies || [])
      .filter((c) => c && c.name && c.value)
      .map((c) => `${c.name}=${c.value}`)
      .join('; ');
    if (cookies.includes('auth_token=')) return cookies;
  } catch {
    // No cookie jar saved; fall through to the values `xactions login` stores.
  }

  const config = await loadConfig();
  if (config.authToken) {
    const parts = [`auth_token=${config.authToken}`];
    if (config.csrfToken) parts.push(`ct0=${config.csrfToken}`);
    return parts.join('; ');
  }

  return null;
}

/**
 * Build the method bag `src/media` resolves targets through: the factory in
 * `scrapers/twitter/http` (`scrapeMedia`, `scrapeProfile`, `scrapeTweetById`,
 * `scrapeCommunityMedia`), plus `searchTweets`, which the factory does not
 * carry. The client `Scraper` has none of these names, so `download` handed
 * one failed on every target.
 *
 * The saved cookies are set on the client directly rather than through the
 * factory's `cookies` option, which would demand ct0 and spend a request
 * validating the session before the first read.
 *
 * @param {object} [options] - Passed to the HTTP client (proxy, rateLimitStrategy, ...)
 * @returns {Promise<object>}
 */
async function createMediaScrapers(options = {}) {
  const [{ createHttpScraper: createFactory }, { searchTweets }] = await Promise.all([
    import('../scrapers/twitter/http/index.js'),
    import('../scrapers/twitter/http/search.js'),
  ]);
  const clientOptions = { ...options };
  delete clientOptions.cookies;
  const scrapers = await createFactory(clientOptions);
  const cookies = await loadSavedCookieString();
  if (cookies) scrapers.client.setCookies(cookies);
  if (typeof scrapers.searchTweets !== 'function') {
    scrapers.searchTweets = (query, opts) => searchTweets(scrapers.client, query, opts);
  }
  // Logged out, X refuses the media-tab query (403) but serves the timeline,
  // so a profile download reads its media from the posts instead.
  if (!cookies) {
    const viaMediaTab = scrapers.scrapeMedia.bind(scrapers);
    const { AuthError } = await import('../scrapers/twitter/http/errors.js');
    scrapers.scrapeMedia = async (handle, opts = {}) => {
      try {
        return await viaMediaTab(handle, opts);
      } catch (error) {
        if (!(error instanceof AuthError)) throw error;
        const items = await mediaFromTimeline(handle, opts.limit || 100);
        return items.map((item) => ({
          url: item.url,
          mediaType: item.type,
          tweetId: item.tweetUrl.split('/status/')[1],
          username: handle,
          altText: item.altText ?? null,
        }));
      }
    };
    // A single post the same way, through the guest rails the hosted MCP
    // server reads posts with.
    const viaTweetDetail = scrapers.scrapeTweetById.bind(scrapers);
    scrapers.scrapeTweetById = async (id) => {
      try {
        return await viaTweetDetail(id);
      } catch (error) {
        if (!(error instanceof AuthError)) throw error;
        const { getPost } = await import('../edge/postReader.js');
        const post = await getPost(id);
        return {
          id: post.id,
          username: post.author?.username,
          userId: post.author?.id,
          createdAt: post.createdAt,
          media: (post.media || []).map((m) => ({
            tweetId: post.id,
            mediaType: m.type,
            url: m.url,
            width: m.width ?? 0,
            height: m.height ?? 0,
            bitrate: m.variants?.[0]?.bitrate ?? 0,
            altText: m.altText ?? null,
          })),
        };
      }
    };
  }
  return scrapers;
}

/**
 * Fail loudly when a scrape came back empty.
 *
 * Silently reporting "0 results" as success is the single most confusing thing
 * a scraper can do: it is indistinguishable from an account that genuinely has
 * nothing, so nobody files a bug and everybody assumes the tool is broken.
 *
 * @param {unknown[]} results
 * @param {string} what - Noun for the message, e.g. "tweets"
 * @param {string} hint - What the user should try next
 * @throws {Error} When results is empty
 */
function assertNotEmpty(results, what, hint) {
  if (results && results.length > 0) return;
  throw new Error(
    `No ${what} returned. This usually means X served an empty page rather than ` +
      `that none exist.\n  ${hint}`,
  );
}

/** Suggested next step when an unauthenticated read comes back empty. */
const AUTH_HINT =
  'Run `xactions login` with your auth_token cookie (DevTools > Application > Cookies > x.com), ' +
  'or retry in a minute if you are being rate limited.';

/**
 * Smart output handler — routes data to the right exporter based on file extension.
 * Supports: .json, .csv, .xlsx, plus --google-sheets flag.
 *
 * @param {Object[]} data - Array of objects to export
 * @param {Object} options - CLI options (output, googleSheets, sheetName)
 * @param {string} defaultName - Default filename stem (e.g., 'followers')
 */
/** Record kind per smartOutput default name, so --compact knows which columns matter. */
const COMPACT_KIND = { followers: 'user', following: 'user', tweets: 'tweet', report: 'report' };

async function smartOutput(data, options, defaultName = 'data', { toFile = false } = {}) {
  const mode = resolveOutputMode(program, options);
  // With `toFile` the caller has already printed to stdout and wants only the
  // file written, so confirmations go to stderr and never into a pipe.
  const notify = toFile || mode.compact || options.json ? console.error : console.log;

  if (!toFile) {
    // `--compact` is the agent-facing sibling of `--json`: one record per line,
    // essential fields only. Like `--json` it is a stdout contract and wins
    // over every file destination.
    if (mode.compact) {
      printCompact(data, { kind: COMPACT_KIND[defaultName] || 'record', fields: mode.fields });
      return;
    }

    // `--json` is an explicit "give me the data on stdout" and outranks every
    // destination flag. These commands already default to JSON when no
    // destination is set, but a script written against the documented contract
    // (`--json` works on every read command) must not silently write a file
    // instead of piping, and must not fail with "unknown option" either.
    if (options.json) {
      console.log(JSON.stringify(data, null, 2));
      return;
    }
  }

  // Google Sheets export
  if (options.googleSheets) {
    try {
      const { exportToGoogleSheets } = await import('../plugins/google-sheets/index.js');
      const result = await exportToGoogleSheets(data, {
        spreadsheetId: options.googleSheets,
        sheetName: options.sheetName || defaultName,
        mode: options.sheetMode || 'append',
      });
      notify(chalk.green(`✓ Exported ${result.rowsWritten} rows to Google Sheets`));
      notify(chalk.gray(`  → ${result.url}`));
      return;
    } catch (error) {
      console.error(chalk.red(`Google Sheets export failed: ${error.message}`));
      console.error(chalk.yellow('Falling back to JSON output...'));
    }
  }

  // File output
  if (options.output) {
    const ext = path.extname(options.output).toLowerCase();
    await fs.mkdir(path.dirname(path.resolve(options.output)), { recursive: true });

    if (ext === '.xlsx') {
      try {
        const { exportToExcel } = await import('../plugins/excel/index.js');
        const result = await exportToExcel(data, {
          filepath: options.output,
          sheetName: options.sheetName || defaultName,
        });
        notify(chalk.green(`✓ Saved ${result.rowsWritten} rows to ${options.output}`));
        return;
      } catch (error) {
        console.error(chalk.red(`Excel export failed: ${error.message}`));
        console.error(chalk.yellow('Falling back to JSON...'));
      }
    }

    if (ext === '.csv') {
      await scrapers.exportToCSV(data, options.output);
    } else {
      await scrapers.exportToJSON(data, options.output);
    }
    notify(chalk.green(`✓ Saved to ${options.output}`));
    return;
  }

  if (toFile) return;

  // Default: print JSON to stdout
  console.log(JSON.stringify(data, null, 2));
}

// ============================================================================
// CLI Setup
// ============================================================================

program
  .name('xactions')
  .description(chalk.bold('⚡ XActions - The Complete X/Twitter Automation Toolkit'))
  .version(VERSION)
  .option('--compact', 'One record per line, essential fields only, no colours or spinners (for agents and pipes)')
  .option('--fields <list>', 'With --compact: comma-separated fields to print, e.g. id,text,likes');

/** Option placeholders that promise a number, e.g. `--limit <number>`. */
const NUMERIC_PLACEHOLDER = /<(number|n|ms|seconds|minutes|days)>/;

/**
 * Reject a non-numeric value for any option whose placeholder promises a
 * number. `parseInt('abc')` is NaN, and NaN slipped through every clamp:
 * `--limit abc` scraped nothing and `monitor --interval abc` polled every
 * millisecond. Negative values are refused too, unless the option's own
 * default is negative (`--threshold -0.3`).
 *
 * @param {import('commander').Command} command
 * @returns {string|null} The error message, or null when every value is fine
 */
function invalidNumericOption(command) {
  for (const option of command.options) {
    if (!NUMERIC_PLACEHOLDER.test(option.flags)) continue;
    const value = command.getOptionValue(option.attributeName());
    if (value === undefined || value === null || typeof value === 'boolean') continue;
    const number = Number(value);
    const allowsNegative = Number(option.defaultValue) < 0;
    if (String(value).trim() === '' || !Number.isFinite(number) || (number < 0 && !allowsNegative)) {
      return `option '${option.flags}' expects a ${allowsNegative ? '' : 'non-negative '}number, got "${value}"`;
    }
  }
  return null;
}

program.hook('preAction', (_root, command) => {
  const problem = invalidNumericOption(command);
  if (problem) command.error(`error: ${problem}`);

  // Create the parent of an output path before any work starts, so a typo'd
  // directory costs nothing rather than failing after the whole scrape.
  const output = command.getOptionValue('output');
  if (typeof output === 'string' && output) {
    try {
      mkdirSync(path.dirname(path.resolve(output)), { recursive: true });
    } catch (error) {
      command.error(`error: cannot create the directory for --output ${output}: ${error.message}`);
    }
  }
});

// ============================================================================
// Commands that live in their own modules
//
// index.js is long enough that adding to it makes it harder to read, so
// anything new is registered from src/cli/commands/. Each module owns its
// flags, its rendering and its error handling, and takes whatever it needs
// from here as an explicit dependency rather than reaching back in.
// ============================================================================

registerConnectCommand(program);
registerDoctorCommand(program);
registerAskCommand(program);
registerReportCommand(program, { createHttpScraper, smartOutput });
registerBriefCommand(program, { createHttpScraper });
registerEngageCommand(program, { createHttpScraper, loadConfig, configDir: CONFIG_DIR });
registerDownloadCommand(program, { createMediaScrapers, loadConfig });
registerReputationCommand(program, { createHttpScraper, loadConfig });
registerQuickstartCommand(program, { version: VERSION });
registerCompletionCommand(program);
registerSkillsCommand(program);
registerDraftsCommand(program);
registerOrgCommand(program);
registerArchiveCommand(program);
registerXapiCommand(program);

// ============================================================================
// Auth Commands
// ============================================================================

program
  .command('login')
  .description('Set up authentication with session cookie')
  .option(
    '--cookies-file <path>',
    'Import cookies from a file (or - for stdin): Netscape cookies.txt, Cookie-Editor / EditThisCookie JSON, Playwright / Puppeteer storageState, or a raw "auth_token=...; ct0=..." string',
  )
  .option(
    '--from-browser [browser]',
    'Read x.com cookies from a locally installed browser: chrome, chromium, brave, edge, arc, or firefox (default: firefox)',
  )
  .action(async (options) => {
    // --cookies-file: parse an export and save it through the session path.
    if (options.cookiesFile) {
      const { parseCookieInput } = await import('../client/auth/cookieImport.js');
      // `-` reads stdin, so `docker run -i ... login --cookies-file - < cookies.txt`
      // imports a file the container user could not read through a mount.
      const fromStdin = options.cookiesFile === '-';
      const source = fromStdin ? 'stdin' : options.cookiesFile;
      const spinner = ora(`Reading cookies from ${source}`).start();
      try {
        if (fromStdin && process.stdin.isTTY) {
          throw new Error('--cookies-file - reads stdin, but stdin is a terminal. Pipe the file in: xactions login --cookies-file - < cookies.txt');
        }
        const text = fromStdin ? await readStdinText() : await fs.readFile(options.cookiesFile, 'utf-8');
        const cookies = parseCookieInput(text);
        const { authToken, csrfToken, count } = await saveImportedSession(cookies);
        spinner.succeed(chalk.green(`Imported ${count} x.com cookie${count === 1 ? '' : 's'}${fromStdin ? ' from stdin' : ''}`));
        reportSessionSaved(authToken, csrfToken);
      } catch (error) {
        spinner.fail(chalk.red(error.message));
        process.exitCode = 1;
      }
      return;
    }

    // --from-browser: read cookies straight out of the browser's cookie DB.
    if (options.fromBrowser !== undefined) {
      const { readBrowserCookies, SUPPORTED_BROWSERS } = await import('../client/auth/cookieImport.js');
      const browser = options.fromBrowser === true ? 'firefox' : String(options.fromBrowser).toLowerCase();
      if (!SUPPORTED_BROWSERS.includes(browser)) {
        console.error(
          chalk.red(`Unknown browser "${browser}". Supported: ${SUPPORTED_BROWSERS.join(', ')}.`),
        );
        process.exitCode = 1;
        return;
      }
      const spinner = ora(`Reading x.com cookies from ${browser}`).start();
      try {
        const cookies = readBrowserCookies(browser);
        const { authToken, csrfToken, count } = await saveImportedSession(cookies);
        spinner.succeed(chalk.green(`Imported ${count} x.com cookie${count === 1 ? '' : 's'} from ${browser}`));
        reportSessionSaved(authToken, csrfToken);
      } catch (error) {
        spinner.fail(chalk.red(error.message));
        process.exitCode = 1;
      }
      return;
    }

    // Default: interactive paste of auth_token + ct0.
    console.log(chalk.cyan('\n⚡ XActions Login Setup\n'));
    console.log(chalk.gray('Fastest paths (no DevTools):'));
    console.log(chalk.gray('  xactions login --from-browser firefox    Read cookies from your browser'));
    console.log(chalk.gray('  xactions login --cookies-file cookies.txt  Import an exported cookies file'));
    console.log(chalk.gray('  xactions connect                          Log in through a real browser\n'));
    console.log(chalk.gray('Or paste them by hand:'));
    console.log(chalk.gray('1. Go to x.com and log in'));
    console.log(chalk.gray('2. Open DevTools (F12) → Application → Cookies → https://x.com'));
    console.log(chalk.gray('3. Copy the values of "auth_token" and "ct0"\n'));
    console.log(
      chalk.gray('   ct0 is the CSRF token. Without it X treats the session as logged out,')
    );
    console.log(chalk.gray('   so search, bookmarks, and DMs stay unavailable.\n'));

    const { cookie, csrf } = await inquirer.prompt([
      {
        type: 'password',
        name: 'cookie',
        message: 'Enter your auth_token cookie:',
        mask: '*',
      },
      {
        type: 'password',
        name: 'csrf',
        message: 'Enter your ct0 cookie (optional, press Enter to skip):',
        mask: '*',
      },
    ]);

    const config = await loadConfig();
    config.authToken = cookie;
    if (csrf) {
      config.csrfToken = csrf;
    } else {
      delete config.csrfToken;
    }
    await saveConfig(config);

    console.log(chalk.green('\n✓ Authentication saved!'));
    if (!csrf) {
      console.log(
        chalk.yellow('  No ct0 saved — login-only endpoints (search, DMs) will still be blocked.\n')
      );
    } else {
      console.log('');
    }
  });

/**
 * Print the outcome of a cookie import in a consistent voice, warning when the
 * CSRF token is missing (session-tier endpoints stay blocked without it).
 *
 * @param {string|undefined} authToken
 * @param {string|undefined} csrfToken
 */
function reportSessionSaved(authToken, csrfToken) {
  if (!authToken) {
    console.log(
      chalk.yellow('  No auth_token found in that source. Make sure you were logged in to x.com when exporting.\n'),
    );
    return;
  }
  console.log(chalk.gray(`  Saved to ${COOKIE_FILE} (owner-only)`));
  if (!csrfToken) {
    console.log(
      chalk.yellow('  No ct0 found — login-only endpoints (search, DMs) will stay blocked until you re-import with ct0.\n'),
    );
  } else {
    console.log(chalk.gray('  auth_token + ct0 captured. Session-tier commands are unlocked.\n'));
  }
}

program
  .command('logout')
  .description('Remove saved authentication')
  .action(async () => {
    const config = await loadConfig();
    delete config.authToken;
    delete config.csrfToken;
    await saveConfig(config);
    // `login --from-browser` and `--cookies-file` save the session here, and it
    // is read before the config, so leaving it kept the session logged in.
    await fs.rm(COOKIE_FILE, { force: true });
    console.log(chalk.green('\n✓ Logged out: the saved session and cookies are removed\n'));
  });

// ============================================================================
// Profile Commands
// ============================================================================

program
  .command('profile <username>')
  .description('Get profile information for a user')
  .option('-j, --json', 'Output as JSON')
  .action(async (username, options) => {
    const mode = resolveOutputMode(program, options);
    const spinner = createSpinner(`Fetching profile for @${username}`, mode);

    try {
      const scraper = await createHttpScraper();
      const profile = await scraper.getProfile(username);

      if (!profile || !profile.id) {
        throw new Error(
          `X returned no profile data for @${username}. Check the handle, or ${AUTH_HINT}`,
        );
      }

      spinner.stop();

      if (mode.compact) {
        printCompact(profile, { kind: 'profile', fields: mode.fields });
      } else if (options.json) {
        console.log(JSON.stringify(profile, null, 2));
      } else {
        console.log(chalk.bold(`\n⚡ @${profile.username || username}\n`));
        console.log(`  ${chalk.cyan('Name:')}      ${profile.name || 'N/A'}`);
        console.log(`  ${chalk.cyan('Bio:')}       ${profile.bio || 'N/A'}`);
        console.log(`  ${chalk.cyan('Location:')}  ${profile.location || 'N/A'}`);
        console.log(`  ${chalk.cyan('Website:')}   ${profile.website || 'N/A'}`);
        const joined = profile.joined ? new Date(profile.joined) : null;
        console.log(
          `  ${chalk.cyan('Joined:')}    ${joined && !Number.isNaN(joined.valueOf()) ? joined.toISOString().slice(0, 10) : 'N/A'}`
        );
        console.log(
          `  ${chalk.cyan('Following:')} ${formatNumber(profile.followingCount || 0)}  ${chalk.cyan('Followers:')} ${formatNumber(profile.followersCount || 0)}`
        );
        console.log(
          `  ${chalk.cyan('Tweets:')}    ${formatNumber(profile.tweetCount || 0)}  ${chalk.cyan('Listed:')}    ${formatNumber(profile.listedCount || 0)}`
        );
        if (profile.verified || profile.isBlueVerified) console.log(`  ${chalk.blue('✓ Verified')}`);
        console.log();
      }
    } catch (error) {
      spinner.fail('Failed to fetch profile');
      console.error(chalk.red(error.message));
      process.exitCode = 1;
    }
  });

// ============================================================================
// Scraper Commands
// ============================================================================

program
  .command('followers <username>')
  .description('Scrape followers for a user')
  .option('-l, --limit <number>', 'Maximum followers to scrape', '100')
  .option('-o, --output <file>', 'Output file (json, csv, or xlsx)')
  .option('--google-sheets <id>', 'Export directly to a Google Sheet (spreadsheet ID)')
  .option('--sheet-name <name>', 'Sheet/tab name for xlsx or Google Sheets export')
  .option('--sheet-mode <mode>', 'Google Sheets write mode: append, replace, new-sheet', 'append')
  .option('--json', 'Force JSON on stdout, ignoring --output and --google-sheets')
  .action(async (username, options) => {
    const limit = parseInt(options.limit);
    const spinner = createSpinner(`Scraping followers for @${username}`, resolveOutputMode(program, options));

    try {
      const scraper = await createHttpScraper();

      const followers = [];
      for await (const follower of scraper.getFollowers(username, limit)) {
        followers.push(follower);
        spinner.text = `Scraping followers for @${username} (${followers.length}/${limit})`;
      }

      assertNotEmpty(followers, `followers for @${username}`, AUTH_HINT);
      spinner.succeed(`Scraped ${followers.length} followers`);

      await smartOutput(followers, options, 'followers');
    } catch (error) {
      spinner.fail('Failed to scrape followers');
      console.error(chalk.red(error.message));
      process.exitCode = 1;
    }
  });

program
  .command('following <username>')
  .description('Scrape accounts a user is following')
  .option('-l, --limit <number>', 'Maximum to scrape', '100')
  .option('-o, --output <file>', 'Output file (json, csv, or xlsx)')
  .option('--google-sheets <id>', 'Export directly to a Google Sheet (spreadsheet ID)')
  .option('--sheet-name <name>', 'Sheet/tab name for xlsx or Google Sheets export')
  .option('--sheet-mode <mode>', 'Google Sheets write mode: append, replace, new-sheet', 'append')
  .option('--json', 'Force JSON on stdout, ignoring --output and --google-sheets')
  .action(async (username, options) => {
    const limit = parseInt(options.limit);
    const spinner = createSpinner(`Scraping following for @${username}`, resolveOutputMode(program, options));

    try {
      const scraper = await createHttpScraper();

      const following = [];
      for await (const account of scraper.getFollowing(username, limit)) {
        following.push(account);
        spinner.text = `Scraping following for @${username} (${following.length}/${limit})`;
      }

      assertNotEmpty(following, `accounts followed by @${username}`, AUTH_HINT);
      spinner.succeed(`Scraped ${following.length} following`);

      await smartOutput(following, options, 'following');
    } catch (error) {
      spinner.fail('Failed to scrape following');
      console.error(chalk.red(error.message));
      process.exitCode = 1;
    }
  });

program
  .command('non-followers <username>')
  .description('Find accounts that don\'t follow back')
  .option('-l, --limit <number>', 'Maximum to check', '500')
  .option('-o, --output <file>', 'Output file')
  .option('--json', 'Force JSON on stdout, ignoring --output and --google-sheets')
  .action(async (username, options) => {
    const limit = parseInt(options.limit);
    const mode = resolveOutputMode(program, options);
    const spinner = createSpinner('Analyzing follow relationships...', mode);

    try {
      const scraper = await createHttpScraper();

      spinner.text = 'Reading following list...';
      const following = [];
      for await (const account of scraper.getFollowing(username, limit)) {
        following.push(account);
        spinner.text = `Reading following list (${following.length})`;
      }
      assertNotEmpty(following, `accounts followed by @${username}`, AUTH_HINT);

      spinner.text = 'Reading follower list...';
      const followerHandles = new Set();
      for await (const follower of scraper.getFollowers(username, limit)) {
        followerHandles.add(follower.username.toLowerCase());
        spinner.text = `Reading follower list (${followerHandles.size})`;
      }
      assertNotEmpty([...followerHandles], `followers of @${username}`, AUTH_HINT);

      // The GraphQL follow lists carry no `followsBack` flag, so the previous
      // filter on it matched every single account and reported the entire
      // following list as non-followers. Diff the two lists instead.
      const nonFollowers = following.filter(
        (u) => !followerHandles.has(u.username.toLowerCase()),
      );
      const mutuals = following.filter((u) => followerHandles.has(u.username.toLowerCase()));

      spinner.succeed('Analysis complete!');

      if (mode.compact) {
        printCompact(nonFollowers, { kind: 'user', fields: mode.fields });
        return;
      }

      // `--json` is a stdout contract: the array and nothing else, so the
      // human summary below must not run ahead of it into the pipe.
      if (options.json) {
        console.log(JSON.stringify(nonFollowers, null, 2));
        return;
      }

      console.log(chalk.bold('\n📊 Follow Analysis\n'));
      console.log(`  ${chalk.cyan('Total Following:')} ${following.length}`);
      console.log(`  ${chalk.green('Mutuals:')}         ${mutuals.length}`);
      console.log(`  ${chalk.red('Non-Followers:')}   ${nonFollowers.length}`);
      console.log();

      if (nonFollowers.length > 0) {
        console.log(chalk.yellow('Non-followers:'));
        nonFollowers.slice(0, 20).forEach((u) => {
          console.log(`  @${u.username} - ${u.name || 'Unknown'}`);
        });
        if (nonFollowers.length > 20) {
          console.log(chalk.gray(`  ... and ${nonFollowers.length - 20} more`));
        }
      }

      if (options.output) {
        await scrapers.exportToJSON(nonFollowers, options.output);
        console.log(chalk.green(`\n✓ Full list saved to ${options.output}`));
      }
    } catch (error) {
      spinner.fail('Failed to analyze');
      console.error(chalk.red(error.message));
      process.exitCode = 1;
    }
  });

program
  .command('tweets <username>')
  .description('Scrape tweets from a user')
  .option('-l, --limit <number>', 'Maximum tweets', '50')
  .option('-r, --replies', 'Include replies')
  .option('-o, --output <file>', 'Output file (json, csv, or xlsx)')
  .option('--google-sheets <id>', 'Export directly to a Google Sheet (spreadsheet ID)')
  .option('--sheet-name <name>', 'Sheet/tab name for xlsx or Google Sheets export')
  .option('--sheet-mode <mode>', 'Google Sheets write mode: append, replace, new-sheet', 'append')
  .option('--json', 'Force JSON on stdout, ignoring --output and --google-sheets')
  .action(async (username, options) => {
    const limit = parseInt(options.limit);
    const spinner = createSpinner(`Scraping tweets from @${username}`, resolveOutputMode(program, options));

    try {
      const scraper = await createHttpScraper();
      const stream = options.replies
        ? scraper.getTweetsAndReplies(username, limit)
        : scraper.getTweets(username, limit);

      const tweets = [];
      for await (const tweet of stream) {
        tweets.push(tweet);
        spinner.text = `Scraping tweets from @${username} (${tweets.length}/${limit})`;
      }

      assertNotEmpty(tweets, `tweets for @${username}`, AUTH_HINT);
      spinner.succeed(`Scraped ${tweets.length} tweets`);

      await smartOutput(tweets, options, 'tweets');
    } catch (error) {
      spinner.fail('Failed to scrape tweets');
      console.error(chalk.red(error.message));
      process.exitCode = 1;
    }
  });

/** Values `search --filter` accepts. */
const SEARCH_FILTERS = ['latest', 'top', 'people', 'photos', 'videos'];

program
  .command('search <query>')
  .description('Search for tweets')
  .option('-l, --limit <number>', 'Maximum results', '50')
  .option('-f, --filter <type>', 'Filter: latest, top, people, photos, videos', 'latest')
  .option('-o, --output <file>', 'Output file')
  .option('--json', 'Force JSON on stdout, ignoring --output and --google-sheets')
  .action(async (query, options) => {
    const limit = parseInt(options.limit);
    const mode = resolveOutputMode(program, options);
    const filter = String(options.filter).toLowerCase();
    if (!SEARCH_FILTERS.includes(filter)) {
      console.error(chalk.red(`Unknown --filter "${options.filter}". Use one of: ${SEARCH_FILTERS.join(', ')}.`));
      process.exitCode = 1;
      return;
    }
    const people = filter === 'people';
    const spinner = createSpinner(`Searching for "${query}"`, mode);

    try {
      const scraper = await createHttpScraper();
      const { SearchMode } = await import('../client/index.js');

      // `people` is a different timeline (accounts, not posts), so it goes
      // through searchProfiles and prints user records. It used to fall back
      // to Latest and return tweets without a word.
      const stream = people
        ? scraper.searchProfiles(query, limit)
        : scraper.searchTweets(query, limit, {
            latest: SearchMode.Latest,
            top: SearchMode.Top,
            photos: SearchMode.Photos,
            videos: SearchMode.Videos,
          }[filter]);

      const results = [];
      for await (const item of stream) {
        results.push(item);
        spinner.text = `Searching for "${query}" (${results.length}/${limit})`;
        if (results.length >= limit) break;
      }

      assertNotEmpty(results, `${people ? 'accounts' : 'results'} for "${query}"`, AUTH_HINT);
      spinner.succeed(`Found ${results.length} ${people ? 'accounts' : 'tweets'}`);

      if (mode.compact) {
        printCompact(results, { kind: people ? 'user' : 'tweet', fields: mode.fields });
      } else if (options.json) {
        console.log(JSON.stringify(results, null, 2));
      } else if (options.output) {
        await scrapers.exportToJSON(results, options.output);
        console.log(chalk.green(`✓ Saved to ${options.output}`));
      } else {
        console.log(JSON.stringify(results, null, 2));
      }
    } catch (error) {
      spinner.fail('Search failed');
      console.error(chalk.red(error.message));
      process.exitCode = 1;
    }
  });

program
  .command('hashtag <tag>')
  .description('Scrape tweets for a hashtag')
  .option('-l, --limit <number>', 'Maximum results', '50')
  .option('-o, --output <file>', 'Output file')
  .option('--json', 'Force JSON on stdout, ignoring --output and --google-sheets')
  .action(async (tag, options) => {
    const limit = parseInt(options.limit);
    const hashtag = tag.startsWith('#') ? tag : `#${tag}`;
    const mode = resolveOutputMode(program, options);
    const spinner = createSpinner(`Scraping ${hashtag}`, mode);
    let browser = null;

    try {
      browser = await scrapers.createBrowser();
      const page = await scrapers.createPage(browser);

      const config = await loadConfig();
      if (config.authToken) {
        await scrapers.loginWithCookie(page, config.authToken);
      }

      const tweets = await scrapers.scrapeHashtag(page, tag, { limit });
      await browser.close();
      browser = null;

      assertNotEmpty(tweets, `tweets for ${hashtag}`, AUTH_HINT);
      spinner.succeed(`Found ${tweets.length} tweets`);

      if (mode.compact) {
        printCompact(tweets, { kind: 'tweet', fields: mode.fields });
      } else if (options.json) {
        console.log(JSON.stringify(tweets, null, 2));
      } else if (options.output) {
        await scrapers.exportToJSON(tweets, options.output);
        console.log(chalk.green(`✓ Saved to ${options.output}`));
      } else {
        console.log(JSON.stringify(tweets, null, 2));
      }
    } catch (error) {
      spinner.fail('Scraping failed');
      console.error(chalk.red(error.message));
      process.exitCode = 1;
    } finally {
      // A failed navigation or login left Chromium running and the CLI hung.
      if (browser) await browser.close().catch(() => {});
    }
  });

program
  .command('thread <url>')
  .description('Scrape a full tweet thread')
  .option('-o, --output <file>', 'Output file')
  .option('--json', 'Force JSON on stdout, ignoring --output and --google-sheets')
  .action(async (url, options) => {
    const mode = resolveOutputMode(program, options);
    const spinner = createSpinner('Scraping thread...', mode);

    try {
      const tweetId = url.match(/status(?:es)?\/(\d{5,})/)?.[1] || (/^\d{5,}$/.test(url) ? url : null);
      if (!tweetId) {
        throw new Error(`Could not find a tweet id in "${url}". Pass a status URL or a numeric id.`);
      }

      let thread;
      try {
        const client = await createTwitterHttpClient();
        const { scrapeFullThread } = await import('../scrapers/twitter/http/thread.js');
        const result = await scrapeFullThread(client, tweetId);
        thread = [result.rootTweet, ...result.authorReplies].filter(Boolean);
      } catch (error) {
        // TweetDetail answers 403 to visitors without a session. Logged out,
        // read the thread through the guest rails the hosted MCP server uses
        // (the reply chain up to the root, then the author's continuation).
        const { AuthError } = await import('../scrapers/twitter/http/errors.js');
        if ((await loadSavedCookieString()) || !(error instanceof AuthError)) throw error;
        const { getThread } = await import('../edge/postReader.js');
        const { posts } = await getThread(tweetId, { limit: 50 });
        thread = posts.map((post) => ({
          id: post.id,
          username: post.author?.username,
          name: post.author?.name,
          date: post.createdAt,
          createdAt: post.createdAt,
          text: post.text,
          likes: post.metrics?.likes,
          retweets: post.metrics?.reposts,
          replies: post.metrics?.replies,
          views: post.metrics?.views,
          url: post.url,
        }));
      }

      assertNotEmpty(thread, 'tweets in thread', AUTH_HINT);
      spinner.succeed(`Scraped ${thread.length} tweets in thread`);

      if (mode.compact) {
        printCompact(thread, { kind: 'tweet', fields: mode.fields });
      } else if (options.json) {
        console.log(JSON.stringify(thread, null, 2));
      } else if (options.output) {
        await scrapers.exportToJSON(thread, options.output);
        console.log(chalk.green(`✓ Saved to ${options.output}`));
      } else {
        console.log('\n' + chalk.bold('🧵 Thread:\n'));
        thread.forEach((tweet, i) => {
          console.log(chalk.cyan(`${i + 1}.`) + ` ${tweet.text?.slice(0, 100)}...`);
          console.log(chalk.gray(`   ${tweet.createdAt || tweet.timestamp || ''}\n`));
        });
      }
    } catch (error) {
      spinner.fail('Failed to scrape thread');
      console.error(chalk.red(error.message));
      process.exitCode = 1;
    }
  });

program
  .command('article <url>')
  .description('Read the full text of an X long-form Article')
  .option('-o, --output <file>', 'Output file')
  .option('--json', 'Force JSON on stdout, ignoring --output and --google-sheets')
  .action(async (url, options) => {
    const mode = resolveOutputMode(program, options);
    const spinner = createSpinner('Fetching article...', mode);

    try {
      const client = await createTwitterHttpClient();
      const { scrapeArticle } = await import('../scrapers/twitter/http/tweets.js');
      const article = await scrapeArticle(client, url);

      // The preview alone is not the article; reporting it as one would be the
      // silent partial result the read commands refuse to give.
      if (!article.text) {
        throw new Error(`X returned only the preview of article ${article.id}, not its body.\n  ${AUTH_HINT}`);
      }
      spinner.succeed(`Fetched "${article.title || article.id}"`);

      if (mode.compact) {
        printCompact(article, { kind: 'article', fields: mode.fields });
      } else if (options.json) {
        console.log(JSON.stringify(article, null, 2));
      } else if (options.output) {
        await scrapers.exportToJSON(article, options.output);
        console.log(chalk.green(`✓ Saved to ${options.output}`));
      } else {
        console.log('\n' + chalk.bold(article.title || '(untitled)'));
        console.log(chalk.gray(`@${article.author.username}  ${article.createdAt || ''}  ${article.url}\n`));
        console.log(article.text + '\n');
      }
    } catch (error) {
      spinner.fail('Failed to fetch article');
      console.error(chalk.red(error.message));
      process.exitCode = 1;
    }
  });

program
  .command('media <username>')
  .description('Scrape media from a user')
  .option('-l, --limit <number>', 'Maximum items', '50')
  .option('-o, --output <file>', 'Output file')
  .option('--json', 'Force JSON on stdout, ignoring --output and --google-sheets')
  .action(async (username, options) => {
    const limit = parseInt(options.limit);
    const mode = resolveOutputMode(program, options);
    const spinner = createSpinner(`Scraping media from @${username}`, mode);

    try {
      const handle = username.replace(/^@/, '');
      const loggedIn = Boolean(await loadSavedCookieString());
      let media;
      try {
        const client = await createTwitterHttpClient();
        const { scrapeMedia } = await import('../scrapers/twitter/http/media.js');
        const raw = await scrapeMedia(client, handle, { limit });
        media = raw.map((m) => ({
          type: m.mediaType,
          url: m.url,
          tweetUrl: m.tweetId ? `https://x.com/${handle}/status/${m.tweetId}` : undefined,
          width: m.width || undefined,
          height: m.height || undefined,
          altText: m.altText || undefined,
        }));
      } catch (error) {
        // X answers the media-tab query with 403 to visitors without a
        // session, while the timeline stays public. Logged out, read the
        // media off the timeline instead of failing a read AGENTS.md lists
        // as public.
        const { AuthError } = await import('../scrapers/twitter/http/errors.js');
        if (loggedIn || !(error instanceof AuthError)) throw error;
        media = await mediaFromTimeline(handle, limit);
      }

      assertNotEmpty(media, 'media items', AUTH_HINT);
      spinner.succeed(`Found ${media.length} media items`);

      if (mode.compact) {
        printCompact(media, { kind: 'media', fields: mode.fields });
      } else if (options.json) {
        console.log(JSON.stringify(media, null, 2));
      } else if (options.output) {
        await scrapers.exportToJSON(media, options.output);
        console.log(chalk.green(`✓ Saved to ${options.output}`));
      } else {
        console.log(JSON.stringify(media, null, 2));
      }
    } catch (error) {
      spinner.fail('Failed to scrape media');
      console.error(chalk.red(error.message));
      process.exitCode = 1;
    }
  });

// ============================================================================
// Plugin Commands
// ============================================================================

const pluginCmd = program
  .command('plugin')
  .description('Manage XActions plugins');

pluginCmd
  .command('install <name>')
  .description('Install a plugin (npm package name or local path)')
  .action(async (name) => {
    const spinner = ora(`Installing plugin "${name}"`).start();
    try {
      const { installPlugin } = await import('../plugins/manager.js');
      const info = await installPlugin(name);
      spinner.succeed(`Installed plugin "${info.name}" v${info.version}`);
      console.log(chalk.gray(`  ${info.description || ''}`));
      if (info.tools) console.log(chalk.cyan(`  MCP tools: ${info.tools}`));
      if (info.scrapers) console.log(chalk.cyan(`  Scrapers: ${info.scrapers}`));
      if (info.routes) console.log(chalk.cyan(`  API routes: ${info.routes}`));
      if (info.actions) console.log(chalk.cyan(`  Browser actions: ${info.actions}`));
    } catch (error) {
      spinner.fail(`Failed to install plugin "${name}"`);
      console.error(chalk.red(error.message));
      process.exitCode = 1;
    }
  });

pluginCmd
  .command('remove <name>')
  .description('Remove an installed plugin')
  .action(async (name) => {
    const spinner = ora(`Removing plugin "${name}"`).start();
    try {
      const { removePlugin } = await import('../plugins/manager.js');
      await removePlugin(name);
      spinner.succeed(`Removed plugin "${name}"`);
    } catch (error) {
      spinner.fail(`Failed to remove plugin "${name}"`);
      console.error(chalk.red(error.message));
      process.exitCode = 1;
    }
  });

pluginCmd
  .command('list')
  .description('List installed plugins')
  .action(async () => {
    try {
      const { listPlugins } = await import('../plugins/manager.js');
      const plugins = await listPlugins();

      if (plugins.length === 0) {
        console.log(chalk.gray('\n  No plugins installed.'));
        console.log(chalk.gray('  Install one with: xactions plugin install <name>\n'));
        return;
      }

      console.log(chalk.bold.cyan('\n⚡ Installed Plugins\n'));
      for (const p of plugins) {
        const status = p.enabled
          ? chalk.green('● enabled')
          : chalk.gray('○ disabled');
        console.log(`  ${status}  ${chalk.bold(p.name)} ${chalk.gray('v' + p.version)}`);
        if (p.description) console.log(`         ${chalk.gray(p.description)}`);
      }
      console.log('');
    } catch (error) {
      console.error(chalk.red('Failed to list plugins: ' + error.message));
      process.exitCode = 1;
    }
  });

pluginCmd
  .command('enable <name>')
  .description('Enable a disabled plugin')
  .action(async (name) => {
    try {
      const { enablePlugin } = await import('../plugins/manager.js');
      await enablePlugin(name);
      console.log(chalk.green(`✓ Plugin "${name}" enabled`));
    } catch (error) {
      console.error(chalk.red(error.message));
      process.exitCode = 1;
    }
  });

pluginCmd
  .command('disable <name>')
  .description('Disable a plugin without removing it')
  .action(async (name) => {
    try {
      const { disablePlugin } = await import('../plugins/manager.js');
      await disablePlugin(name);
      console.log(chalk.green(`✓ Plugin "${name}" disabled`));
    } catch (error) {
      console.error(chalk.red(error.message));
      process.exitCode = 1;
    }
  });

pluginCmd
  .command('discover')
  .description('Discover XActions plugins in node_modules')
  .action(async () => {
    const spinner = ora('Scanning node_modules...').start();
    try {
      const { discoverPlugins } = await import('../plugins/loader.js');
      const found = await discoverPlugins();

      if (found.length === 0) {
        spinner.info('No XActions plugins found in node_modules.');
        console.log(chalk.gray('  Install plugins with: npm install xactions-plugin-<name>'));
      } else {
        spinner.succeed(`Found ${found.length} plugin(s):`);
        for (const name of found) {
          console.log(chalk.cyan(`  • ${name}`));
        }
        console.log(chalk.gray('\n  Install with: xactions plugin install <name>'));
      }
    } catch (error) {
      spinner.fail('Failed to discover plugins');
      console.error(chalk.red(error.message));
      process.exitCode = 1;
    }
  });

// ============================================================================
// Stream Commands
// ============================================================================

const streamCmd = program
  .command('stream')
  .description('Real-time event streaming for X/Twitter accounts');

streamCmd
  .command('start <type> <username>')
  .description('Start a stream (type: tweet, follower, mention)')
  .option('-i, --interval <seconds>', 'Poll interval in seconds', '60')
  .action(async (type, username, options) => {
    const spinner = ora(`Starting ${type} stream for @${username}`).start();
    try {
      const { createStream } = await import('../streaming/index.js');
      const config = await loadConfig();
      const stream = await createStream({
        type,
        username,
        interval: parseInt(options.interval, 10) * 1000,
        authToken: config.authToken || undefined,
      });
      spinner.succeed(`Stream started: ${stream.id}`);
      console.log(chalk.gray(`  Type: ${stream.type}`));
      console.log(chalk.gray(`  Username: @${stream.username}`));
      console.log(chalk.gray(`  Interval: ${stream.interval / 1000}s`));
      console.log(chalk.cyan('\n  Events will be emitted via Socket.IO.'));
      console.log(chalk.cyan(`  Room: stream:${stream.id}`));
    } catch (error) {
      spinner.fail('Failed to start stream');
      console.error(chalk.red(error.message));
      process.exitCode = 1;
    }
  });

streamCmd
  .command('stop <streamId>')
  .description('Stop an active stream')
  .action(async (streamId) => {
    const spinner = ora(`Stopping stream ${streamId}`).start();
    try {
      const { stopStream } = await import('../streaming/index.js');
      await stopStream(streamId);
      spinner.succeed(`Stream stopped: ${streamId}`);
    } catch (error) {
      spinner.fail('Failed to stop stream');
      console.error(chalk.red(error.message));
      process.exitCode = 1;
    }
  });

streamCmd
  .command('list')
  .description('List active streams')
  .action(async () => {
    try {
      const { listStreams, getPoolStatus } = await import('../streaming/index.js');
      const streams = await listStreams();
      const pool = getPoolStatus();

      if (streams.length === 0) {
        console.log(chalk.gray('\n  No active streams.'));
        console.log(chalk.gray('  Start one with: xactions stream start <type> <username>\n'));
        return;
      }

      console.log(chalk.bold.cyan('\n📡 Active Streams\n'));
      for (const s of streams) {
        const statusColor = s.status === 'running' ? chalk.green : chalk.yellow;
        console.log(`  ${statusColor('●')} ${chalk.bold(s.id)}`);
        console.log(`    Type: ${s.type}  User: @${s.username}  Interval: ${s.interval / 1000}s`);
        console.log(`    Status: ${statusColor(s.status)}  Polls: ${s.pollCount}  Errors: ${s.errorCount}`);
        if (s.lastPollAt) console.log(chalk.gray(`    Last poll: ${s.lastPollAt}`));
        console.log('');
      }

      console.log(chalk.gray(`  Browser pool: ${pool.browsers}/${pool.maxBrowsers} browsers`));
      console.log('');
    } catch (error) {
      console.error(chalk.red('Failed to list streams: ' + error.message));
      process.exitCode = 1;
    }
  });

streamCmd
  .command('history <streamId>')
  .description('Show recent events for a stream')
  .option('-l, --limit <number>', 'Max events', '20')
  .option('-t, --type <eventType>', 'Filter by event type (e.g. stream:tweet)')
  .action(async (streamId, options) => {
    try {
      const { getStreamHistory } = await import('../streaming/index.js');
      const events = await getStreamHistory(streamId, {
        limit: parseInt(options.limit, 10),
        eventType: options.type,
      });

      if (events.length === 0) {
        console.log(chalk.gray('\n  No events yet for this stream.\n'));
        return;
      }

      console.log(chalk.bold.cyan(`\n📡 Events for ${streamId}\n`));
      for (const e of events) {
        const time = chalk.gray(new Date(e.timestamp).toLocaleTimeString());
        const type = chalk.cyan(e.type);
        console.log(`  ${time} ${type}`);
        if (e.data?.text) console.log(`    ${e.data.text.slice(0, 120)}`);
        if (e.data?.action) console.log(`    ${e.data.action}: ${e.data.follower || e.data.delta || ''}`);
      }
      console.log('');
    } catch (error) {
      console.error(chalk.red('Failed to get history: ' + error.message));
      process.exitCode = 1;
    }
  });

streamCmd
  .command('pause <streamId>')
  .description('Pause an active stream (retains state)')
  .action(async (streamId) => {
    const spinner = ora(`Pausing stream ${streamId}`).start();
    try {
      const { pauseStream } = await import('../streaming/index.js');
      await pauseStream(streamId);
      spinner.succeed(`Stream paused: ${streamId}`);
      console.log(chalk.gray('  Resume with: xactions stream resume ' + streamId));
    } catch (error) {
      spinner.fail('Failed to pause stream');
      console.error(chalk.red(error.message));
      process.exitCode = 1;
    }
  });

streamCmd
  .command('resume <streamId>')
  .description('Resume a paused stream')
  .action(async (streamId) => {
    const spinner = ora(`Resuming stream ${streamId}`).start();
    try {
      const { resumeStream } = await import('../streaming/index.js');
      await resumeStream(streamId);
      spinner.succeed(`Stream resumed: ${streamId}`);
    } catch (error) {
      spinner.fail('Failed to resume stream');
      console.error(chalk.red(error.message));
      process.exitCode = 1;
    }
  });

streamCmd
  .command('status <streamId>')
  .description('Get detailed status of a stream')
  .action(async (streamId) => {
    try {
      const { getStreamStatus } = await import('../streaming/index.js');
      const s = await getStreamStatus(streamId);
      if (!s) {
        console.error(chalk.red(`\n  Stream not found: ${streamId}\n`));
        process.exitCode = 1;
        return;
      }
      const statusColor = s.status === 'running' ? chalk.green : s.status === 'paused' ? chalk.yellow : chalk.red;
      console.log(chalk.bold.cyan(`\n📡 Stream ${s.id}\n`));
      console.log(`  Type:      ${s.type}`);
      console.log(`  Username:  @${s.username}`);
      console.log(`  Status:    ${statusColor(s.status)}`);
      console.log(`  Interval:  ${s.interval / 1000}s`);
      console.log(`  Polls:     ${s.pollCount}`);
      console.log(`  Events:    ${s.eventCount || 0}`);
      console.log(`  Errors:    ${s.errorCount}`);
      if (s.lastPollAt) console.log(`  Last poll: ${chalk.gray(s.lastPollAt)}`);
      if (s.createdAt) console.log(`  Created:   ${chalk.gray(s.createdAt)}`);
      console.log('');
    } catch (error) {
      console.error(chalk.red('Failed to get status: ' + error.message));
      process.exitCode = 1;
    }
  });

streamCmd
  .command('stop-all')
  .description('Stop all active streams')
  .action(async () => {
    const spinner = ora('Stopping all streams').start();
    try {
      const { stopAllStreams } = await import('../streaming/index.js');
      const result = await stopAllStreams();
      spinner.succeed(`All streams stopped (${result.stopped || 0} streams)`);
    } catch (error) {
      spinner.fail('Failed to stop all streams');
      console.error(chalk.red(error.message));
      process.exitCode = 1;
    }
  });

// ============================================================================
// Workflow Commands
// ============================================================================

const workflowCmd = program
  .command('workflow')
  .description('Manage and run automation workflows');

workflowCmd
  .command('create')
  .description('Create a workflow from a JSON file or interactively')
  .option('-f, --file <path>', 'Path to workflow JSON file')
  .action(async (options) => {
    try {
      const workflows = (await import('../workflows/index.js')).default;

      if (options.file) {
        const content = await fs.readFile(options.file, 'utf-8');
        const definition = JSON.parse(content);
        const workflow = await workflows.create(definition);
        console.log(chalk.green(`✓ Workflow created: ${workflow.name} (${workflow.id})`));
        return;
      }

      // Interactive creation
      const answers = await inquirer.prompt([
        { type: 'input', name: 'name', message: 'Workflow name:' },
        { type: 'input', name: 'description', message: 'Description (optional):' },
        {
          type: 'select',
          name: 'triggerType',
          message: 'Trigger type:',
          choices: ['manual', 'schedule', 'webhook'],
        },
        {
          type: 'input',
          name: 'cron',
          message: 'Cron expression (e.g., */30 * * * *):',
          when: (a) => a.triggerType === 'schedule',
        },
      ]);

      const trigger = { type: answers.triggerType };
      if (answers.cron) trigger.cron = answers.cron;

      const workflow = await workflows.create({
        name: answers.name,
        description: answers.description,
        trigger,
        steps: [],
      });

      console.log(chalk.green(`✓ Workflow created: ${workflow.name} (${workflow.id})`));
      console.log(chalk.gray('  Add steps by editing the workflow JSON or using the API.'));
    } catch (error) {
      console.error(chalk.red('Failed to create workflow: ' + error.message));
      process.exitCode = 1;
    }
  });

workflowCmd
  .command('run <name>')
  .description('Run a workflow by name or ID')
  .option('--auth <token>', 'X/Twitter session cookie for authentication')
  .action(async (name, options) => {
    const spinner = ora(`Running workflow "${name}"`).start();
    try {
      const workflows = (await import('../workflows/index.js')).default;
      const config = await loadConfig();

      const result = await workflows.run(name, {
        trigger: 'cli',
        authToken: options.auth || config.authToken,
        onProgress: (event) => {
          if (event.type === 'step_start') {
            spinner.text = `Step ${event.step + 1}/${event.total}: ${event.name}`;
          } else if (event.type === 'step_error') {
            spinner.warn(`Step error: ${event.error}`);
          } else if (event.type === 'condition_failed') {
            spinner.info(`Condition not met at step ${event.step}: ${event.details}`);
          }
        },
      });

      if (result.status === 'completed') {
        spinner.succeed(`Workflow "${result.workflowName}" completed (${result.stepsCompleted}/${result.totalSteps} steps)`);
      } else if (result.status === 'failed') {
        spinner.fail(`Workflow failed: ${result.error}`);
        process.exitCode = 1;
      } else {
        spinner.info(`Workflow finished with status: ${result.status}`);
      }

      if (result.steps) {
        console.log(chalk.bold('\nStep Results:'));
        for (const step of result.steps) {
          const icon = step.status === 'completed' ? chalk.green('✓') : step.status === 'skipped' ? chalk.yellow('○') : chalk.red('✗');
          console.log(`  ${icon} ${step.name} — ${step.status}`);
          if (step.error) console.log(chalk.red(`    Error: ${step.error}`));
        }
      }
    } catch (error) {
      spinner.fail('Failed to run workflow');
      console.error(chalk.red(error.message));
      process.exitCode = 1;
    }
  });

workflowCmd
  .command('list')
  .description('List all workflows')
  .action(async () => {
    try {
      const workflows = (await import('../workflows/index.js')).default;
      const list = await workflows.list();

      if (list.length === 0) {
        console.log(chalk.gray('\n  No workflows found.'));
        console.log(chalk.gray('  Create one with: xactions workflow create -f workflow.json\n'));
        return;
      }

      console.log(chalk.bold.cyan('\n⚡ Workflows\n'));
      for (const wf of list) {
        const status = wf.enabled ? chalk.green('● enabled') : chalk.gray('○ disabled');
        const trigger = wf.trigger?.type || 'manual';
        console.log(`  ${status}  ${chalk.bold(wf.name)} ${chalk.gray(`(${wf.id?.slice(0, 8)}...)`)}`);
        console.log(`         Trigger: ${trigger}  Steps: ${wf.stepsCount}`);
        if (wf.description) console.log(`         ${chalk.gray(wf.description)}`);
        console.log('');
      }
    } catch (error) {
      console.error(chalk.red('Failed to list workflows: ' + error.message));
      process.exitCode = 1;
    }
  });

workflowCmd
  .command('delete <id>')
  .description('Delete a workflow')
  .action(async (id) => {
    try {
      const workflows = (await import('../workflows/index.js')).default;
      const deleted = await workflows.remove(id);
      if (deleted) {
        console.log(chalk.green(`✓ Workflow deleted: ${id}`));
      } else {
        console.error(chalk.red(`Workflow not found: ${id}`));
        process.exitCode = 1;
      }
    } catch (error) {
      console.error(chalk.red('Failed to delete workflow: ' + error.message));
      process.exitCode = 1;
    }
  });

workflowCmd
  .command('actions')
  .description('List available workflow actions')
  .action(async () => {
    try {
      const workflows = (await import('../workflows/index.js')).default;
      const actions = workflows.listActions();

      console.log(chalk.bold.cyan('\n⚡ Available Workflow Actions\n'));

      const categories = {};
      for (const action of actions) {
        const cat = action.category || 'general';
        if (!categories[cat]) categories[cat] = [];
        categories[cat].push(action);
      }

      for (const [cat, acts] of Object.entries(categories)) {
        console.log(chalk.bold(`  ${cat.toUpperCase()}`));
        for (const a of acts) {
          console.log(`    ${chalk.cyan(a.name)} — ${a.description}`);
        }
        console.log('');
      }
    } catch (error) {
      console.error(chalk.red('Failed to list actions: ' + error.message));
      process.exitCode = 1;
    }
  });

workflowCmd
  .command('runs <workflowId>')
  .description('Show execution history for a workflow')
  .option('-l, --limit <number>', 'Max runs to show', '10')
  .action(async (workflowId, options) => {
    try {
      const workflows = (await import('../workflows/index.js')).default;
      const runsList = await workflows.runs(workflowId, parseInt(options.limit, 10));

      if (runsList.length === 0) {
        console.log(chalk.gray('\n  No runs found for this workflow.\n'));
        return;
      }

      console.log(chalk.bold.cyan('\n📊 Execution History\n'));
      for (const r of runsList) {
        const statusIcon = r.status === 'completed' ? chalk.green('✓') : r.status === 'failed' ? chalk.red('✗') : chalk.yellow('●');
        const time = r.startedAt ? new Date(r.startedAt).toLocaleString() : 'N/A';
        console.log(`  ${statusIcon} ${chalk.gray(r.id?.slice(0, 8))}  ${r.status}  ${r.stepsCompleted}/${r.totalSteps} steps  ${chalk.gray(time)}`);
        if (r.error) console.log(chalk.red(`    Error: ${r.error}`));
      }
      console.log('');
    } catch (error) {
      console.error(chalk.red('Failed to get runs: ' + error.message));
      process.exitCode = 1;
    }
  });

// ============================================================================
// Social Graph Commands
// ============================================================================

const graphCmd = program
  .command('graph')
  .description('Build and analyze social network graphs');

graphCmd
  .command('build <username>')
  .description('Build a social graph by crawling an account\'s network')
  .option('-d, --depth <number>', 'Crawl depth (1 = direct only, 2 = friends-of-friends)', '2')
  .option('-n, --max-nodes <number>', 'Maximum nodes to crawl', '500')
  .option('--auth <token>', 'X/Twitter session cookie')
  .action(async (username, options) => {
    const spinner = ora(`Building social graph for @${username.replace(/^@/, '')}...`).start();
    try {
      const graph = (await import('../graph/index.js')).default;
      const config = await loadConfig();

      const result = await graph.build(username, {
        depth: parseInt(options.depth, 10),
        maxNodes: parseInt(options.maxNodes, 10),
        authToken: options.auth || config.authToken,
        onProgress: (event) => {
          if (event.phase === 'crawling') {
            spinner.text = `Crawling @${event.username} (depth ${event.depth}) — ${event.nodesCount} nodes, ${event.edgesCount} edges`;
          }
        },
      });

      spinner.succeed(`Graph built: ${result.nodes?.length || 0} nodes, ${result.edges?.length || 0} edges (ID: ${result.id?.slice(0, 8)}...)`);
      console.log(chalk.gray(`  Saved to ~/.xactions/graphs/${result.id}.json`));
    } catch (error) {
      spinner.fail('Failed to build graph');
      console.error(chalk.red(error.message));
      process.exitCode = 1;
    }
  });

graphCmd
  .command('analyze <graphId>')
  .description('Run analysis on an existing graph (clusters, influence, bridges)')
  .action(async (graphId) => {
    const spinner = ora('Analyzing graph...').start();
    try {
      const graph = (await import('../graph/index.js')).default;
      const data = await graph.get(graphId);
      if (!data) {
        spinner.fail(`Graph not found: ${graphId}`);
        process.exitCode = 1;
        return;
      }

      const analysis = graph.analyze(data);
      spinner.succeed('Analysis complete');

      console.log(chalk.bold.cyan('\n📊 Graph Analysis\n'));
      console.log(`  Nodes: ${chalk.bold(analysis.nodesCount)}  Edges: ${chalk.bold(analysis.edgesCount)}`);

      if (analysis.clusters.length > 0) {
        console.log(chalk.bold('\n  Clusters:'));
        for (const c of analysis.clusters.slice(0, 5)) {
          console.log(`    ${chalk.cyan(c.label)} — ${c.size} members: ${c.members.slice(0, 5).join(', ')}${c.size > 5 ? '...' : ''}`);
        }
      }

      if (analysis.influenceRanking.length > 0) {
        console.log(chalk.bold('\n  Top Influencers:'));
        for (const u of analysis.influenceRanking.slice(0, 10)) {
          console.log(`    ${chalk.yellow(u.influenceScore.toFixed(1).padStart(5))}  @${u.username}`);
        }
      }

      if (analysis.bridgeAccounts.length > 0) {
        console.log(chalk.bold('\n  Bridge Accounts:'));
        for (const b of analysis.bridgeAccounts.slice(0, 5)) {
          console.log(`    @${chalk.cyan(b.username)} — betweenness: ${b.betweenness}`);
        }
      }

      if (analysis.orbits) {
        const o = analysis.orbits.summary;
        console.log(chalk.bold('\n  Orbit Analysis:'));
        console.log(`    Inner circle: ${o.innerCircle}  Active: ${o.active}  Outer ring: ${o.outerRing}  Periphery: ${o.periphery}`);
      }

      console.log('');
    } catch (error) {
      spinner.fail('Analysis failed');
      console.error(chalk.red(error.message));
      process.exitCode = 1;
    }
  });

graphCmd
  .command('recommend <graphId>')
  .description('Get follow/engage/unfollow recommendations from a graph')
  .action(async (graphId) => {
    try {
      const graph = (await import('../graph/index.js')).default;
      const data = await graph.get(graphId);
      if (!data) {
        console.error(chalk.red(`Graph not found: ${graphId}`));
        process.exitCode = 1;
        return;
      }

      const recs = graph.recommend(data, data.seed);

      console.log(chalk.bold.cyan(`\n💡 Recommendations for @${recs.seed}\n`));

      if (recs.followSuggestions.length > 0) {
        console.log(chalk.bold('  Follow these:'));
        for (const s of recs.followSuggestions.slice(0, 8)) {
          console.log(`    ${chalk.green('+')} @${s.username} — ${s.reason}`);
        }
      }

      if (recs.engageSuggestions.length > 0) {
        console.log(chalk.bold('\n  Engage with:'));
        for (const s of recs.engageSuggestions.slice(0, 8)) {
          console.log(`    ${chalk.yellow('★')} @${s.username} — ${s.reason}`);
        }
      }

      if (recs.competitorWatch.length > 0) {
        console.log(chalk.bold('\n  Watch these:'));
        for (const s of recs.competitorWatch.slice(0, 5)) {
          console.log(`    ${chalk.cyan('◉')} @${s.username} — ${s.reason}`);
        }
      }

      if (recs.safeToUnfollow.length > 0) {
        console.log(chalk.bold('\n  Safe to unfollow:'));
        for (const s of recs.safeToUnfollow.slice(0, 8)) {
          console.log(`    ${chalk.gray('−')} @${s.username} — ${s.reason}`);
        }
      }

      console.log('');
    } catch (error) {
      console.error(chalk.red('Failed to get recommendations: ' + error.message));
      process.exitCode = 1;
    }
  });

graphCmd
  .command('export <graphId>')
  .description('Export a graph for visualization')
  .option('-f, --format <format>', 'Output format: html, gexf, d3', 'html')
  .option('-o, --output <path>', 'Output file path')
  .action(async (graphId, options) => {
    try {
      const graphMod = (await import('../graph/index.js')).default;
      const data = await graphMod.get(graphId);
      if (!data) {
        console.error(chalk.red(`Graph not found: ${graphId}`));
        process.exitCode = 1;
        return;
      }

      const format = options.format || 'html';
      const result = graphMod.visualize(data, format);

      const ext = format === 'gexf' || format === 'gephi' ? 'gexf' : format === 'html' ? 'html' : 'json';
      const defaultPath = `graph-${data.seed}-${Date.now()}.${ext}`;
      const outPath = options.output || defaultPath;

      const { default: fsPromises } = await import('fs/promises');
      const content = typeof result === 'string' ? result : JSON.stringify(result, null, 2);
      await fsPromises.writeFile(outPath, content);

      console.log(chalk.green(`✓ Graph exported to ${outPath} (${format})`));
    } catch (error) {
      console.error(chalk.red('Failed to export graph: ' + error.message));
      process.exitCode = 1;
    }
  });

graphCmd
  .command('list')
  .description('List all saved graphs')
  .action(async () => {
    try {
      const graph = (await import('../graph/index.js')).default;
      const graphs = await graph.list();

      if (graphs.length === 0) {
        console.log(chalk.gray('\n  No graphs found. Build one with: xactions graph build @username\n'));
        return;
      }

      console.log(chalk.bold.cyan('\n📊 Saved Graphs\n'));
      for (const g of graphs) {
        const status = g.status === 'complete' ? chalk.green('● complete') : g.status === 'crawling' ? chalk.yellow('● crawling') : chalk.gray(`● ${g.status}`);
        console.log(`  ${status}  ${chalk.bold('@' + g.seed)} ${chalk.gray(`(${g.id?.slice(0, 8)}...)`)}`);
        console.log(`         ${g.nodesCount} nodes, ${g.edgesCount} edges  ${chalk.gray(g.createdAt || '')}`);
        console.log('');
      }
    } catch (error) {
      console.error(chalk.red('Failed to list graphs: ' + error.message));
      process.exitCode = 1;
    }
  });

graphCmd
  .command('delete <graphId>')
  .description('Delete a saved graph')
  .action(async (graphId) => {
    try {
      const graph = (await import('../graph/index.js')).default;
      const deleted = await graph.delete(graphId);
      if (deleted) {
        console.log(chalk.green(`✓ Graph deleted: ${graphId}`));
      } else {
        console.error(chalk.red(`Graph not found: ${graphId}`));
        process.exitCode = 1;
      }
    } catch (error) {
      console.error(chalk.red('Failed to delete graph: ' + error.message));
      process.exitCode = 1;
    }
  });

// ============================================================================
// Portability Commands (export, migrate, diff)
// ============================================================================

program
  .command('export <username>')
  .description('Export a Twitter account (profile, tweets, followers, following, bookmarks)')
  .option('-f, --format <formats>', 'Output formats: json,csv,xlsx,md,html (comma-separated)', 'json,csv,md,html')
  .option('--only <phases>', 'Export only specific phases: profile,tweets,followers,following,bookmarks,likes (comma-separated)')
  .option('-l, --limit <number>', 'Maximum items per phase', '500')
  .option('-o, --output <dir>', 'Custom output directory')
  .action(async (username, options) => {
    const user = username.replace(/^@/, '');
    const formats = options.format.split(',').map((s) => s.trim());
    const only = options.only ? options.only.split(',').map((s) => s.trim()) : undefined;
    const limit = parseInt(options.limit) || 500;

    const spinner = ora(`Exporting @${user}...`).start();

    try {
      const browser = await scrapers.createBrowser();
      const page = await scrapers.createPage(browser);

      const config = await loadConfig();
      if (config.authToken) {
        await scrapers.loginWithCookie(page, config.authToken);
      }

      const { exportAccount } = await import('../portability/exporter.js');
      const summary = await exportAccount({
        page,
        username: user,
        formats,
        only,
        limit,
        outputDir: options.output,
        scrapers,
        onProgress: ({ phase, completed, total, currentItem }) => {
          spinner.text = `[${phase}] ${currentItem || ''} (${completed}/${total})`;
        },
      });

      await browser.close();

      spinner.succeed(`Export complete → ${summary.dir}`);

      // Show summary
      console.log('');
      for (const [phase, info] of Object.entries(summary.phases || {})) {
        const status = info.skipped ? chalk.gray('(cached)') : chalk.green('✓');
        console.log(`  ${status} ${chalk.bold(phase)}: ${info.count} items`);
      }
      if (summary.archiveViewer) {
        console.log(`\n  ${chalk.cyan('Archive viewer:')} ${summary.archiveViewer}`);
      }
      if (summary.errors?.length > 0) {
        console.log(`\n  ${chalk.yellow('Errors:')}`);
        for (const e of summary.errors) {
          console.log(`    ${chalk.red(e.phase)}: ${e.error}`);
        }
      }
      console.log('');
    } catch (error) {
      spinner.fail('Export failed');
      console.error(chalk.red(error.message));
      process.exitCode = 1;
    }
  });

program
  .command('migrate <username>')
  .description('Migrate Twitter data to Bluesky or Mastodon')
  .requiredOption('--to <platform>', 'Target platform: bluesky or mastodon')
  .option('--dry-run', 'Preview migration without executing (default)', true)
  .option('--execute', 'Actually execute the migration')
  .option('--export-dir <dir>', 'Path to export directory (auto-detected if omitted)')
  .option('-l, --limit <number>', 'Max tweets to migrate', '50')
  .action(async (username, options) => {
    const user = username.replace(/^@/, '');
    const dryRun = !options.execute;
    const platform = options.to.toLowerCase();

    if (!['bluesky', 'mastodon'].includes(platform)) {
      console.error(chalk.red('Platform must be "bluesky" or "mastodon"'));
      process.exitCode = 1;
      return;
    }

    // Find export directory
    let exportDir = options.exportDir;
    if (!exportDir) {
      const { promises: fs } = await import('fs');
      const exportsRoot = path.join(process.cwd(), 'exports');
      try {
        const dirs = await fs.readdir(exportsRoot);
        const match = dirs
          .filter((d) => d.startsWith(user + '_'))
          .sort()
          .pop();
        if (match) exportDir = path.join(exportsRoot, match);
      } catch { /* no exports dir */ }
    }

    if (!exportDir) {
      console.error(chalk.red(`No export found for @${user}. Run "xactions export @${user}" first.`));
      process.exitCode = 1;
      return;
    }

    const spinner = ora(`${dryRun ? 'Previewing' : 'Executing'} migration to ${platform}...`).start();

    try {
      // The per-platform migrators take `tweetLimit`; the `migrate()` wrapper
      // does not forward it, which is why `--limit` was always 50. Call the
      // migrator directly, after the same export-directory check the wrapper makes.
      const { migrateToBluesky, migrateToMastodon } = await import('../portability/importer.js');
      try {
        await fs.access(exportDir);
      } catch {
        throw new Error(`Export directory not found: ${exportDir}`);
      }
      const run = platform === 'bluesky' ? migrateToBluesky : migrateToMastodon;
      const summary = await run({
        exportDir,
        dryRun,
        tweetLimit: parseInt(options.limit, 10) || 50,
        onProgress: ({ phase, completed, total }) => {
          spinner.text = `[${phase}] ${completed}/${total}`;
        },
      });

      spinner.succeed(`Migration ${dryRun ? 'preview' : ''} complete`);

      console.log(`\n  Platform: ${chalk.cyan(platform)}`);
      console.log(`  Mode: ${dryRun ? chalk.yellow('DRY RUN') : chalk.green('EXECUTE')}`);
      console.log(`  Tweets: ${summary.tweets.migrated}/${summary.tweets.total} ready`);
      console.log(`  Follows: ${summary.follows.matched}/${summary.follows.total} matchable`);

      if (dryRun) {
        console.log(`\n  ${chalk.yellow('This was a dry run. Add --execute to perform the migration.')}`);
      }

      if (summary.actions.length > 0) {
        console.log(`\n  ${chalk.gray('Sample actions:')}`);
        for (const a of summary.actions.slice(0, 5)) {
          console.log(`    ${a.type}: ${a.content?.slice(0, 60) || a.twitterUser || ''} [${a.status}]`);
        }
        if (summary.actions.length > 5) {
          console.log(`    ... and ${summary.actions.length - 5} more`);
        }
      }
      console.log('');
    } catch (error) {
      spinner.fail('Migration failed');
      console.error(chalk.red(error.message));
      process.exitCode = 1;
    }
  });

program
  .command('diff <dirA> <dirB>')
  .description('Compare two account exports and show changes')
  .option('-o, --output <dir>', 'Output directory for report (default: dirB)')
  .action(async (dirA, dirB, options) => {
    const spinner = ora('Comparing exports...').start();

    try {
      const { diffAndReport } = await import('../portability/differ.js');
      const { diff, files } = await diffAndReport(dirA, dirB, options.output);
      const s = diff.summary;

      spinner.succeed('Diff complete');

      console.log('');
      console.log(`  ${chalk.bold('Followers:')} ${chalk.green('+' + s.followersGained)} ${chalk.red('-' + s.followersLost)} (net: ${s.netFollowerChange >= 0 ? '+' : ''}${s.netFollowerChange})`);
      console.log(`  ${chalk.bold('Following:')} ${chalk.green('+' + s.followingAdded)} ${chalk.red('-' + s.followingRemoved)}`);
      console.log(`  ${chalk.bold('Tweets:')} ${chalk.green('+' + s.newTweets + ' new')} ${chalk.red(s.deletedTweets + ' deleted')}`);
      console.log(`  ${chalk.bold('Engagement changes:')} ${s.engagementChanges} tweets`);

      if (s.profileChanges > 0) {
        console.log(`  ${chalk.bold('Profile changes:')} ${s.profileChanges}`);
        for (const c of diff.profile.changes) {
          console.log(`    ${c.field}: ${chalk.gray(String(c.before))} → ${chalk.white(String(c.after))}`);
        }
      }

      console.log(`\n  ${chalk.cyan('Report:')} ${files.join(', ')}`);
      console.log('');
    } catch (error) {
      spinner.fail('Diff failed');
      console.error(chalk.red(error.message));
      process.exitCode = 1;
    }
  });

// ============================================================================
// MCP Server
// ============================================================================

// The same server as the `xactions-mcp` bin, reachable through the one
// command a container's ENTRYPOINT names: `docker run -i <image> mcp`. Every
// argument goes to the server untouched (its own parser reads --http, --port,
// --tools and --help), so commander must neither claim nor reject any of them.
program
  .command('mcp')
  .description('Run the MCP server over stdio, or Streamable HTTP with --http (same as xactions-mcp; see xactions mcp --help)')
  .helpOption(false)
  .allowUnknownOption()
  .allowExcessArguments()
  .argument('[args...]', 'Arguments for the MCP server')
  .action(async (args) => {
    const { main } = await import('../mcp/server.js');
    await main(args);
  });

// ============================================================================
// MCP Config Generator
// ============================================================================

program
  .command('mcp-config')
  .description('Generate MCP server config for Claude Desktop, Cursor, Windsurf, etc.')
  .option('-w, --write', 'Write config to Claude Desktop config file')
  .option('-c, --client <client>', 'Target client: claude, cursor, windsurf, vscode (default: claude)')
  .option('--docker', `Run the server from the Docker image (${DOCKER_IMAGE}) instead of npx`)
  .option('--image <ref>', 'With --docker: the image to run, e.g. ghcr.io/nirholas/xactions-cli:browser')
  .action(async (options) => {
    const client = options.client || 'claude';

    if (options.image && !options.docker) {
      console.error(chalk.red('--image only applies with --docker. Add --docker, or drop --image.'));
      process.exitCode = 1;
      return;
    }

    // Detect OS
    const platform = process.platform;
    const home = os.homedir();

    // Config file paths per client and OS
    const configPaths = {
      claude: {
        darwin: path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json'),
        win32: path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json'),
        linux: path.join(home, '.config', 'Claude', 'claude_desktop_config.json'),
      },
      cursor: {
        darwin: path.join(home, '.cursor', 'mcp.json'),
        win32: path.join(home, '.cursor', 'mcp.json'),
        linux: path.join(home, '.cursor', 'mcp.json'),
      },
      windsurf: {
        darwin: path.join(home, '.codeium', 'windsurf', 'mcp_config.json'),
        win32: path.join(home, '.codeium', 'windsurf', 'mcp_config.json'),
        linux: path.join(home, '.codeium', 'windsurf', 'mcp_config.json'),
      },
      vscode: {
        darwin: path.join('.vscode', 'mcp.json'),
        win32: path.join('.vscode', 'mcp.json'),
        linux: path.join('.vscode', 'mcp.json'),
      },
    };

    // An unknown client used to print Claude Desktop's format and exit 0, and
    // --write then did nothing. Refuse it, the same as search --filter does.
    if (!configPaths[client]) {
      console.error(chalk.red(`Unknown --client "${client}". Use one of: ${Object.keys(configPaths).join(', ')}.`));
      process.exitCode = 1;
      return;
    }

    const configPath = configPaths[client][platform] || configPaths[client].linux;

    // Build the MCP config snippet
    const mcpEntry = options.docker
      ? dockerMcpEntry(options.image || DOCKER_IMAGE)
      : {
        command: 'npx',
        args: ['-y', 'xactions-mcp'],
        env: {
          XACTIONS_SESSION_COOKIE: 'your_auth_token_here',
        },
      };

    const fullConfig = client === 'vscode'
      ? { mcp: { servers: { xactions: mcpEntry } } }
      : { mcpServers: { xactions: mcpEntry } };

    console.log(chalk.bold.cyan('\n⚡ XActions MCP Configuration\n'));
    console.log(chalk.gray(`Client: ${client}`));
    console.log(chalk.gray(`OS:     ${platform}`));
    if (configPath) {
      console.log(chalk.gray(`Config: ${configPath}`));
    }
    console.log();
    console.log(chalk.bold('Add this to your config file:\n'));
    console.log(chalk.white(JSON.stringify(fullConfig, null, 2)));
    console.log();
    if (options.docker) {
      console.log(chalk.gray('Docker forwards XACTIONS_SESSION_COOKIE from "env", so the cookie stays out of the'));
      console.log(chalk.gray('command line. To use a session saved in the volume instead, delete "env" and log in once:'));
      console.log(chalk.gray(`  docker run -i --rm -v ${DOCKER_VOLUME} ${options.image || DOCKER_IMAGE} login --cookies-file - < cookies.txt`));
      console.log();
    }

    if (options.write && configPath) {
      try {
        let existing = {};
        try {
          const data = await fs.readFile(configPath, 'utf-8');
          existing = JSON.parse(data);
        } catch {
          // File doesn't exist yet, start fresh
        }

        // Merge
        const key = client === 'vscode' ? 'mcp' : 'mcpServers';
        if (client === 'vscode') {
          existing.mcp = existing.mcp || {};
          existing.mcp.servers = existing.mcp.servers || {};
          existing.mcp.servers.xactions = mcpEntry;
        } else {
          existing[key] = existing[key] || {};
          existing[key].xactions = mcpEntry;
        }

        await fs.mkdir(path.dirname(configPath), { recursive: true });
        await fs.writeFile(configPath, JSON.stringify(existing, null, 2));

        console.log(chalk.green(`✅ Config written to ${configPath}`));
        console.log(chalk.yellow('\n⚠️  Remember to:'));
        console.log(chalk.yellow('   1. Replace "your_auth_token_here" with your actual auth_token'));
        console.log(chalk.yellow(`   2. Restart ${client === 'claude' ? 'Claude Desktop' : client} to apply changes`));
      } catch (error) {
        console.error(chalk.red(`Failed to write config: ${error.message}`));
        console.log(chalk.gray('\nCopy the JSON above and paste it manually.'));
        process.exitCode = 1;
      }
    } else if (options.write) {
      console.log(chalk.yellow('Config path not found for this client/OS. Copy the JSON above manually.'));
    } else {
      console.log(chalk.gray('Tip: Use --write to write directly to the config file.'));
      console.log(chalk.gray(`     xactions mcp-config --write --client ${client}`));
    }

    console.log(chalk.gray('\n📖 Full setup guide: https://github.com/nirholas/XActions/blob/main/docs/mcp-setup.md'));
    console.log();
  });

// ============================================================================
// Info Commands
// ============================================================================

program
  .command('info')
  .description('Show XActions information')
  .action(() => {
    console.log(`
${chalk.bold.cyan('⚡ XActions')} ${chalk.gray(`v${VERSION}`)}

${chalk.bold('The Complete X/Twitter Automation Toolkit')}

${chalk.cyan('Features:')}
  • Scrape profiles, followers, following, tweets
  • Search tweets and hashtags
  • Extract threads, media, and more
  • Export to JSON or CSV
  • No Twitter API required (saves $100-$5000+/mo)

${chalk.cyan('Author:')}
  nich (@nichxbt) - https://github.com/nirholas

${chalk.cyan('Links:')}
  Website:  https://xactions.app
  GitHub:   https://github.com/nirholas/xactions
  Docs:     https://xactions.app/docs

${chalk.yellow('Run "xactions --help" for all commands')}
`);
  });

// ============================================================================
// Analytics Commands
// ============================================================================

program
  .command('sentiment <text>')
  .description('Analyze sentiment of text or tweet content')
  .option('-m, --mode <mode>', 'Analysis mode: rules (default) or llm', 'rules')
  .option('-o, --output <file>', 'Output file (JSON)')
  .action(async (text, options) => {
    const spinner = ora('Analyzing sentiment...').start();
    try {
      const { analyzeSentiment } = await import('../analytics/sentiment.js');
      const result = await analyzeSentiment(text, { mode: options.mode });
      spinner.succeed('Sentiment analysis complete');

      const icon = result.label === 'positive' ? '🟢' : result.label === 'negative' ? '🔴' : '⚪';
      console.log(`\n${icon} ${chalk.bold(result.label.toUpperCase())} (score: ${result.score}, confidence: ${result.confidence})`);
      if (result.keywords.length > 0) {
        console.log(chalk.gray(`   Keywords: ${result.keywords.join(', ')}`));
      }

      if (options.output) {
        const fs = await import('fs/promises');
        await fs.writeFile(options.output, JSON.stringify(result, null, 2));
        console.log(chalk.green(`\n✓ Saved to ${options.output}`));
      }
    } catch (error) {
      spinner.fail('Sentiment analysis failed');
      console.error(chalk.red(error.message));
      process.exitCode = 1;
    }
  });

program
  .command('monitor <target>')
  .description('Start monitoring sentiment for a username or keyword')
  .option('-t, --type <type>', 'Monitor type: mentions, keyword, replies', 'mentions')
  .option('-i, --interval <seconds>', 'Polling interval in seconds', '900')
  .option('-m, --mode <mode>', 'Analysis mode: rules or llm', 'rules')
  .option('--threshold <number>', 'Alert threshold for negative sentiment', '-0.3')
  .option('--webhook <url>', 'Webhook URL for alerts')
  .action(async (target, options) => {
    const spinner = ora(`Starting monitor for ${target}...`).start();
    try {
      const { createMonitor } = await import('../analytics/reputation.js');
      const monitor = createMonitor({
        target,
        type: options.type,
        intervalMs: Math.max(60, parseInt(options.interval)) * 1000,
        sentimentMode: options.mode,
        alertConfig: {
          sentimentThreshold: parseFloat(options.threshold),
          webhookUrl: options.webhook || null,
        },
      });

      spinner.succeed(`Monitor started: ${monitor.id}`);
      console.log(chalk.cyan(`\n📊 Monitoring ${target}`));
      console.log(chalk.gray(`   Type: ${monitor.type}`));
      console.log(chalk.gray(`   Interval: ${monitor.intervalMs / 1000}s`));
      console.log(chalk.gray(`   Mode: ${monitor.sentimentMode}`));
      console.log(chalk.yellow(`\n⚡ Monitor is running. Press Ctrl+C to stop.`));
      console.log(chalk.gray(`   ID: ${monitor.id}`));

      // Keep process alive
      process.on('SIGINT', async () => {
        const { stopMonitor: stop } = await import('../analytics/reputation.js');
        stop(monitor.id);
        console.log(chalk.yellow('\n🛑 Monitor stopped.'));
        process.exit(0);
      });

      // Prevent exit
      await new Promise(() => {});
    } catch (error) {
      spinner.fail('Failed to start monitor');
      console.error(chalk.red(error.message));
      process.exitCode = 1;
    }
  });

program
  .command('report <username>')
  .description('Generate a reputation report for a monitored username')
  .option('-p, --period <period>', 'Report period: 24h, 7d, 30d, all', '7d')
  .option('-f, --format <format>', 'Output format: json or markdown', 'markdown')
  .option('-o, --output <file>', 'Output file')
  .action(async (username, options) => {
    const spinner = ora(`Generating report for @${username}...`).start();
    try {
      const { listMonitors, getMonitor, getMonitorHistory } = await import('../analytics/reputation.js');
      const { generateReport } = await import('../analytics/reports.js');

      const monitors = listMonitors();
      const monitor = monitors.find(m =>
        m.target.replace(/^@/, '').toLowerCase() === username.replace(/^@/, '').toLowerCase()
      );

      if (!monitor) {
        // Monitors and their history live in memory inside the process that
        // runs `xactions monitor`; nothing is written to disk, so a separate
        // `xactions report` process can never see one. Say so rather than
        // implying a monitor would help.
        spinner.fail(`No monitor for @${username.replace(/^@/, '')} in this process`);
        console.error(
          chalk.yellow(
            'Monitors run inside the `xactions monitor` process and keep their history in memory only, ' +
              'so a separate `xactions report` cannot read them. For a one-off account report use ' +
              '`xactions analyze ' + username.replace(/^@/, '') + '`, or `xactions reputation ' + username.replace(/^@/, '') + '` to score its posts.',
          ),
        );
        process.exitCode = 1;
        return;
      }

      const history = getMonitorHistory(monitor.id, { limit: 10000 });
      const { report, markdown } = generateReport(monitor, history, {
        period: options.period,
        format: options.format,
      });

      spinner.succeed('Report generated');

      if (options.format === 'markdown' && markdown) {
        if (options.output) {
          const fs = await import('fs/promises');
          await fs.writeFile(options.output, markdown);
          console.log(chalk.green(`\n✓ Report saved to ${options.output}`));
        } else {
          console.log('\n' + markdown);
        }
      } else {
        if (options.output) {
          const fs = await import('fs/promises');
          await fs.writeFile(options.output, JSON.stringify(report, null, 2));
          console.log(chalk.green(`\n✓ Report saved to ${options.output}`));
        } else {
          console.log(JSON.stringify(report, null, 2));
        }
      }
    } catch (error) {
      spinner.fail('Failed to generate report');
      console.error(chalk.red(error.message));
      process.exitCode = 1;
    }
  });

// ============================================================================
// Cross-Platform Scrape Command
// ============================================================================

/** Compact record kind per `scrape` action, so --compact picks the right columns. */
const SCRAPE_COMPACT_KIND = {
  profile: 'profile',
  followers: 'user',
  following: 'user',
  tweets: 'tweet',
  posts: 'tweet',
  search: 'tweet',
  hashtag: 'tweet',
};

const scrapeCmd = program
  .command('scrape <action> [target]')
  .description('Multi-platform scrape: profile, followers, following, tweets, search, hashtag, trending')
  .option('-p, --platform <platform>', 'Platform: twitter, bluesky, mastodon, threads', 'twitter')
  .option('-u, --username <username>', 'Target username (alternative to positional arg)')
  .option('-q, --query <query>', 'Search query (for search action)')
  .option('-l, --limit <number>', 'Maximum results', '100')
  .option('-i, --instance <url>', 'Mastodon instance URL (e.g. https://mastodon.social)')
  .option('-o, --output <file>', 'Output file (json or csv)')
  .option('-j, --json', 'Output as JSON to stdout (wins over --output)')
  .action(async (action, target, options) => {
    const platform = options.platform.toLowerCase();
    const limit = parseInt(options.limit);
    const username = target || options.username;
    const query = options.query || target;

    const actionLabel = `${platform}/${action}` + (username ? ` @${username}` : query ? ` "${query}"` : '');
    const mode = resolveOutputMode(program, options);
    const spinner = createSpinner(`Scraping ${actionLabel}`, mode);

    try {
      const { scrape } = await import('../scrapers/index.js');

      const scrapeOptions = {
        limit,
        instance: options.instance,
      };

      // Set the right target field based on action
      if (['profile', 'followers', 'following', 'tweets', 'posts'].includes(action)) {
        if (!username) throw new Error(`Action "${action}" requires a username. Usage: xactions scrape ${action} <username> --platform ${platform}`);
        scrapeOptions.username = username;
      } else if (['search'].includes(action)) {
        if (!query) throw new Error('Search action requires a query. Usage: xactions scrape search "query" --platform bluesky');
        scrapeOptions.query = query;
      } else if (['hashtag'].includes(action)) {
        if (!target) throw new Error('Hashtag action requires a tag. Usage: xactions scrape hashtag javascript --platform mastodon');
        scrapeOptions.hashtag = target;
      }

      // For Puppeteer-based platforms, use auth if available
      if (['twitter', 'x', 'threads'].includes(platform)) {
        const config = await loadConfig();
        if (config.authToken) {
          scrapeOptions.authToken = config.authToken;
        }
      }

      const result = await scrape(platform, action, scrapeOptions);
      if (Array.isArray(result)) {
        assertNotEmpty(result, `${action} results from ${platform}`, AUTH_HINT);
      } else if (!result || typeof result !== 'object' || Object.keys(result).length === 0) {
        throw new Error(`No ${action} data returned from ${platform}. ${AUTH_HINT}`);
      }
      spinner.succeed(`Scraped ${actionLabel}`);

      // Same precedence as every other read command: --compact, then --json,
      // then a file, then the default rendering.
      if (mode.compact) {
        printCompact(result, { kind: SCRAPE_COMPACT_KIND[action] || 'record', fields: mode.fields });
      } else if (options.json) {
        console.log(JSON.stringify(result, null, 2));
      } else if (options.output) {
        const ext = path.extname(options.output).toLowerCase();
        const { exportToJSON, exportToCSV } = await import('../scrapers/index.js');
        const data = Array.isArray(result) ? result : [result];
        if (ext === '.csv') {
          await exportToCSV(data, options.output);
        } else {
          await exportToJSON(data, options.output);
        }
        console.log(chalk.green(`✓ Saved to ${options.output}`));
      } else if (Array.isArray(result)) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        // Pretty-print profile-like objects
        console.log(chalk.bold(`\n⚡ ${platform} / ${action}\n`));
        for (const [key, value] of Object.entries(result)) {
          if (value !== null && value !== undefined) {
            console.log(`  ${chalk.cyan(key + ':')} ${typeof value === 'object' ? JSON.stringify(value) : value}`);
          }
        }
        console.log();
      }
    } catch (error) {
      spinner.fail(`Failed to scrape ${actionLabel}`);
      console.error(chalk.red(error.message));
      process.exitCode = 1;
    }
  });

program
  .command('platforms')
  .description('List supported social media platforms')
  .action(() => {
    console.log(chalk.bold('\n⚡ Supported Platforms\n'));
    console.log(`  ${chalk.cyan('twitter')}   X/Twitter — Puppeteer-based scraping (requires auth_token)`);
    console.log(`  ${chalk.cyan('bluesky')}   Bluesky — AT Protocol API (no browser needed)`);
    console.log(`  ${chalk.cyan('mastodon')}  Mastodon — REST API (any instance, no browser needed)`);
    console.log(`  ${chalk.cyan('threads')}   Threads — Puppeteer-based scraping`);
    console.log();
    console.log(chalk.gray('Usage: xactions scrape <action> <target> --platform <platform>'));
    console.log(chalk.gray('Example: xactions scrape profile user.bsky.social --platform bluesky'));
    console.log(chalk.gray('Example: xactions scrape tweets Gargron --platform mastodon --instance https://mastodon.social'));
    console.log();
  });

// ============================================================================
// AI Tweet Writer Commands
// ============================================================================

const ai = program
  .command('ai')
  .description('AI Tweet Writer — analyze voice, generate & rewrite tweets');

ai
  .command('analyze <username>')
  .description('Analyze a user\'s writing voice from their tweets')
  .option('-l, --limit <n>', 'Number of tweets to analyze', '100')
  .option('-o, --output <file>', 'Save voice profile to file')
  .option('--json', 'Output as JSON')
  .action(async (username, options) => {
    const config = await loadConfig();
    const token = config.authToken || config.auth_token || process.env.TWITTER_AUTH_TOKEN;
    if (!token) {
      console.error(chalk.red('✗ Auth token required. Run: xactions login (or xactions connect)'));
      process.exit(1);
    }
    const spinner = ora(`Analyzing @${username}'s writing voice...`).start();
    try {
      const { scrapeTweets, createBrowser, createPage, loginWithCookie } = scrapers;
      const { analyzeVoice, summarizeVoiceProfile } = await import('../ai/index.js');
      const browser = await createBrowser();
      const page = await createPage(browser);
      await loginWithCookie(page, token);
      const tweets = await scrapeTweets(page, username, { limit: parseInt(options.limit) });
      await browser.close();
      if (!tweets || tweets.length === 0) {
        spinner.fail(`No tweets found for @${username}`);
        process.exitCode = 1;
        return;
      }
      spinner.text = `Analyzing ${tweets.length} tweets...`;
      const profile = analyzeVoice(username, tweets);
      spinner.succeed(`Voice analysis complete for @${username}`);

      if (options.json) {
        console.log(JSON.stringify(profile, null, 2));
      } else {
        const summary = summarizeVoiceProfile(profile);
        console.log(chalk.bold(`\n🎤 Voice Profile: @${username}\n`));
        console.log(summary);
      }

      if (options.output) {
        await fs.writeFile(options.output, JSON.stringify(profile, null, 2));
        console.log(chalk.green(`\n✓ Voice profile saved to ${options.output}`));
      }
    } catch (error) {
      spinner.fail('Voice analysis failed');
      console.error(chalk.red(error.message));
      process.exitCode = 1;
    }
  });

ai
  .command('generate <topic>')
  .description('Generate tweets in a user\'s voice')
  .option('-v, --voice <username>', 'Username whose voice to mimic (required)')
  .option('-c, --count <n>', 'Number of tweets to generate', '3')
  .option('-s, --style <style>', 'Style: casual, professional, provocative')
  .option('-t, --type <type>', 'Type: tweet or thread', 'tweet')
  .option('-m, --model <model>', 'Ignored: XActions uses free models only (accepted so older scripts still run)')
  .option('-k, --api-key <key>', 'Optional OpenRouter key; its free tier adds capacity (or set OPENROUTER_API_KEY)')
  .action(async (topic, options) => {
    if (!options.voice) {
      console.error(chalk.red('✗ --voice <username> is required'));
      process.exit(1);
    }
    const config = await loadConfig();
    const token = config.authToken || config.auth_token || process.env.TWITTER_AUTH_TOKEN;
    // Optional: an OpenRouter key adds its free tier to the free lane chain.
    const apiKey = options.apiKey || config.openrouter_api_key || process.env.OPENROUTER_API_KEY;
    if (!token) {
      console.error(chalk.red('✗ Auth token required. Run: xactions login (or xactions connect)'));
      process.exit(1);
    }
    if (apiKey) process.env.OPENROUTER_API_KEY = apiKey;

    const spinner = ora(`Scraping @${options.voice}'s tweets...`).start();
    try {
      const { scrapeTweets, createBrowser, createPage, loginWithCookie } = scrapers;
      const { analyzeVoice, generateTweet, generateThread } = await import('../ai/index.js');
      const browser = await createBrowser();
      const page = await createPage(browser);
      await loginWithCookie(page, token);
      const tweets = await scrapeTweets(page, options.voice, { limit: 100 });
      await browser.close();
      if (!tweets || tweets.length === 0) {
        spinner.fail(`No tweets found for @${options.voice}`);
        process.exitCode = 1;
        return;
      }
      const voiceProfile = analyzeVoice(options.voice, tweets);
      spinner.text = `Generating ${options.type === 'thread' ? 'thread' : 'tweets'} about "${topic}"...`;

      if (options.type === 'thread') {
        const result = await generateThread(voiceProfile, { topic, length: parseInt(options.count) });
        spinner.succeed('Thread generated!');
        console.log(chalk.bold(`\n🧵 Thread: ${topic}\n`));
        result.thread.forEach((t, i) => {
          console.log(chalk.cyan(`  ${i + 1}/${result.thread.length}`) + ` ${t}`);
          console.log();
        });
      } else {
        const result = await generateTweet(voiceProfile, {
          topic,
          count: parseInt(options.count),
          style: options.style,
        });
        spinner.succeed('Tweets generated!');
        console.log(chalk.bold(`\n✍️  Generated Tweets: ${topic}\n`));
        result.tweets.forEach((t, i) => {
          console.log(chalk.cyan(`  ${i + 1}.`) + ` ${t}`);
          console.log();
        });
      }
    } catch (error) {
      spinner.fail('Generation failed');
      console.error(chalk.red(error.message));
      process.exitCode = 1;
    }
  });

ai
  .command('rewrite <text>')
  .description('Rewrite a tweet in a user\'s voice')
  .option('-v, --voice <username>', 'Username whose voice to mimic (required)')
  .option('-g, --goal <goal>', 'Goal: more_engaging, shorter, more_professional, funnier', 'more_engaging')
  .option('-c, --count <n>', 'Number of variations', '3')
  .option('-m, --model <model>', 'Ignored: XActions uses free models only (accepted so older scripts still run)')
  .option('-k, --api-key <key>', 'Optional OpenRouter key; its free tier adds capacity (or set OPENROUTER_API_KEY)')
  .action(async (text, options) => {
    if (!options.voice) {
      console.error(chalk.red('✗ --voice <username> is required'));
      process.exit(1);
    }
    const config = await loadConfig();
    const token = config.authToken || config.auth_token || process.env.TWITTER_AUTH_TOKEN;
    // Optional: an OpenRouter key adds its free tier to the free lane chain.
    const apiKey = options.apiKey || config.openrouter_api_key || process.env.OPENROUTER_API_KEY;
    if (!token) {
      console.error(chalk.red('✗ Auth token required. Run: xactions login (or xactions connect)'));
      process.exit(1);
    }
    if (apiKey) process.env.OPENROUTER_API_KEY = apiKey;

    const spinner = ora(`Scraping @${options.voice}'s tweets...`).start();
    try {
      const { scrapeTweets, createBrowser, createPage, loginWithCookie } = scrapers;
      const { analyzeVoice, rewriteTweet } = await import('../ai/index.js');
      const browser = await createBrowser();
      const page = await createPage(browser);
      await loginWithCookie(page, token);
      const tweets = await scrapeTweets(page, options.voice, { limit: 100 });
      await browser.close();
      if (!tweets || tweets.length === 0) {
        spinner.fail(`No tweets found for @${options.voice}`);
        process.exitCode = 1;
        return;
      }
      const voiceProfile = analyzeVoice(options.voice, tweets);
      spinner.text = 'Rewriting tweet...';
      const result = await rewriteTweet(voiceProfile, text, {
        goal: options.goal,
        count: parseInt(options.count),
      });
      spinner.succeed('Tweet rewritten!');
      console.log(chalk.bold('\n✏️  Rewritten Variations:\n'));
      console.log(chalk.gray(`  Original: ${text}\n`));
      result.rewrites.forEach((t, i) => {
        console.log(chalk.cyan(`  ${i + 1}.`) + ` ${t}`);
        console.log();
      });
    } catch (error) {
      spinner.fail('Rewrite failed');
      console.error(chalk.red(error.message));
      process.exitCode = 1;
    }
  });

ai
  .command('calendar <username>')
  .description('Generate a content calendar for the week')
  .option('-d, --days <n>', 'Number of days', '7')
  .option('-p, --posts-per-day <n>', 'Posts per day', '3')
  .option('-t, --topics <topics>', 'Comma-separated topics')
  .option('-o, --output <file>', 'Save calendar to file')
  .option('-m, --model <model>', 'Ignored: XActions uses free models only (accepted so older scripts still run)')
  .option('-k, --api-key <key>', 'Optional OpenRouter key; its free tier adds capacity (or set OPENROUTER_API_KEY)')
  .action(async (username, options) => {
    const config = await loadConfig();
    const token = config.authToken || config.auth_token || process.env.TWITTER_AUTH_TOKEN;
    // Optional: an OpenRouter key adds its free tier to the free lane chain.
    const apiKey = options.apiKey || config.openrouter_api_key || process.env.OPENROUTER_API_KEY;
    if (!token) {
      console.error(chalk.red('✗ Auth token required. Run: xactions login (or xactions connect)'));
      process.exit(1);
    }
    if (apiKey) process.env.OPENROUTER_API_KEY = apiKey;

    const spinner = ora(`Scraping @${username}'s tweets...`).start();
    try {
      const { scrapeTweets, createBrowser, createPage, loginWithCookie } = scrapers;
      const { analyzeVoice, generateWeek } = await import('../ai/index.js');
      const browser = await createBrowser();
      const page = await createPage(browser);
      await loginWithCookie(page, token);
      const tweets = await scrapeTweets(page, username, { limit: 100 });
      await browser.close();
      if (!tweets || tweets.length === 0) {
        spinner.fail(`No tweets found for @${username}`);
        process.exitCode = 1;
        return;
      }
      const voiceProfile = analyzeVoice(username, tweets);
      const topics = options.topics ? options.topics.split(',').map(t => t.trim()) : undefined;
      spinner.text = `Generating ${options.days}-day content calendar...`;
      const result = await generateWeek(voiceProfile, {
        topics,
        postsPerDay: parseInt(options.postsPerDay),
        days: parseInt(options.days),
      });
      spinner.succeed('Content calendar generated!');
      console.log(chalk.bold(`\n📅 Content Calendar for @${username}\n`));
      for (const day of result.calendar) {
        console.log(chalk.cyan.bold(`  ${day.day}`));
        day.posts.forEach((post, i) => {
          const typeIcon = post.type === 'thread' ? '🧵' : '📝';
          console.log(`    ${typeIcon} ${chalk.gray(post.time || '')} ${post.topic}`);
          console.log(`       ${post.content}`);
          console.log();
        });
      }

      if (options.output) {
        await fs.writeFile(options.output, JSON.stringify(result.calendar, null, 2));
        console.log(chalk.green(`✓ Calendar saved to ${options.output}`));
      }
    } catch (error) {
      spinner.fail('Calendar generation failed');
      console.error(chalk.red(error.message));
      process.exitCode = 1;
    }
  });

// ============================================================================
// Persona & Algorithm Builder Commands
// ============================================================================

const personaCmd = program
  .command('persona')
  .description('Manage personas for algorithm building & automated growth');

personaCmd
  .command('create')
  .description('Create a new persona with interactive setup')
  .option('--preset <preset>', 'Use a niche preset (crypto-degen, tech-builder, ai-researcher, growth-marketer, finance-investor, creative-writer)')
  .option('--name <name>', 'Persona name')
  .option('--strategy <strategy>', 'Growth strategy (aggressive, moderate, conservative, thoughtleader)')
  .option('--activity <pattern>', 'Activity pattern (night-owl, early-bird, nine-to-five, always-on, weekend-warrior)')
  .action(async (options) => {
    const { createPersona, savePersona, NICHE_PRESETS, ACTIVITY_PATTERNS, ENGAGEMENT_STRATEGIES } = await import('../personaEngine.js');

    let preset = options.preset;
    let strategy = options.strategy;
    let activityPattern = options.activity;
    let name = options.name;

    // Interactive mode if options not provided
    if (!preset) {
      const presetAnswer = await inquirer.prompt([{
        type: 'select',
        name: 'preset',
        message: '🎯 Choose your niche:',
        choices: Object.entries(NICHE_PRESETS).map(([key, val]) => ({
          name: `${val.name}${val.topics.length ? ' — ' + val.topics.slice(0, 4).join(', ') : ''}`,
          value: key,
        })),
      }]);
      preset = presetAnswer.preset;
    }

    if (!name) {
      const nameAnswer = await inquirer.prompt([{
        type: 'input',
        name: 'name',
        message: '📛 Persona name:',
        default: NICHE_PRESETS[preset]?.name || 'My Persona',
      }]);
      name = nameAnswer.name;
    }

    if (!strategy) {
      const stratAnswer = await inquirer.prompt([{
        type: 'select',
        name: 'strategy',
        message: '📈 Growth strategy:',
        choices: Object.entries(ENGAGEMENT_STRATEGIES).map(([key, val]) => ({
          name: `${val.name} — ${val.description}`,
          value: key,
        })),
      }]);
      strategy = stratAnswer.strategy;
    }

    if (!activityPattern) {
      const actAnswer = await inquirer.prompt([{
        type: 'select',
        name: 'activity',
        message: '🕐 Activity pattern:',
        choices: Object.entries(ACTIVITY_PATTERNS).map(([key, val]) => ({
          name: `${val.name} — ${val.description}`,
          value: key,
        })),
      }]);
      activityPattern = actAnswer.activity;
    }

    // Custom topics if preset is custom
    let customTopics, customSearchTerms, customTargetAccounts;
    if (preset === 'custom') {
      const customAnswers = await inquirer.prompt([
        { type: 'input', name: 'topics', message: '📌 Topics (comma-separated):', },
        { type: 'input', name: 'searchTerms', message: '🔍 Search terms (comma-separated):', },
        { type: 'input', name: 'targetAccounts', message: '🎯 Target accounts to study (comma-separated, no @):', },
        { type: 'input', name: 'tone', message: '🎭 Describe your tone/voice:', default: 'casual, knowledgeable, authentic' },
      ]);
      customTopics = customAnswers.topics.split(',').map(t => t.trim()).filter(Boolean);
      customSearchTerms = customAnswers.searchTerms.split(',').map(t => t.trim()).filter(Boolean);
      customTargetAccounts = customAnswers.targetAccounts.split(',').map(t => t.trim().replace('@', '')).filter(Boolean);
    }

    const persona = createPersona({
      name,
      preset,
      strategy,
      activityPattern,
      topics: customTopics,
      searchTerms: customSearchTerms,
      targetAccounts: customTargetAccounts,
    });

    const filePath = savePersona(persona);
    console.log(chalk.green(`\n✅ Persona "${persona.name}" created!`));
    console.log(chalk.gray(`   ID: ${persona.id}`));
    console.log(chalk.gray(`   Preset: ${preset}`));
    console.log(chalk.gray(`   Strategy: ${strategy}`));
    console.log(chalk.gray(`   Activity: ${activityPattern}`));
    console.log(chalk.gray(`   Topics: ${persona.niche.topics.join(', ')}`));
    console.log(chalk.gray(`   Saved to: ${filePath}`));
    console.log(chalk.cyan(`\n🚀 Start with: xactions persona run ${persona.id}\n`));
  });

personaCmd
  .command('list')
  .description('List all saved personas')
  .action(async () => {
    const { listPersonas } = await import('../personaEngine.js');
    const personas = listPersonas();

    if (personas.length === 0) {
      console.log(chalk.yellow('No personas found. Create one with: xactions persona create'));
      return;
    }

    console.log(chalk.bold('\n🤖 Saved Personas\n'));
    for (const p of personas) {
      const status = p.lastSessionAt ? chalk.green('●') : chalk.gray('○');
      console.log(`  ${status} ${chalk.bold(p.name)} ${chalk.gray(`(${p.id})`)}`);
      console.log(`    Preset: ${p.preset} | Strategy: ${p.strategy}`);
      console.log(`    Sessions: ${p.totalSessions} | Follows: ${p.totalFollows || 0} | Likes: ${p.totalLikes || 0} | Comments: ${p.totalComments || 0}`);
      if (p.lastSessionAt) {
        console.log(`    Last active: ${new Date(p.lastSessionAt).toLocaleString()}`);
      }
      console.log();
    }
  });

personaCmd
  .command('run <personaId>')
  .description('Start the algorithm builder for a persona (runs 24/7)')
  .option('--headless', 'Run in headless mode (default)', true)
  .option('--no-headless', 'Run with visible browser')
  .option('--dry-run', 'Preview actions without executing')
  .option('--sessions <n>', 'Stop after N sessions (0 = infinite)', '0')
  .option('--token <token>', 'X auth token (overrides saved config)')
  .action(async (personaId, options) => {
    const config = await loadConfig();
    const token = options.token || config.authToken || process.env.XACTIONS_SESSION_COOKIE;

    if (!token) {
      console.error(chalk.red('❌ No auth token. Run "xactions login" first, pass --token, or set XACTIONS_SESSION_COOKIE'));
      process.exitCode = 1;
      return;
    }

    console.log(chalk.bold.cyan('\n🤖 XActions Algorithm Builder\n'));
    console.log(chalk.gray('Press Ctrl+C to stop gracefully\n'));

    try {
      const { startAlgorithmBuilder } = await import('../algorithmBuilder.js');

      await startAlgorithmBuilder({
        personaId,
        authToken: token,
        headless: options.headless,
        dryRun: options.dryRun,
        maxSessions: parseInt(options.sessions),
        onSessionComplete: ({ persona, stats, sessionCount }) => {
          console.log(chalk.green(`\n✅ Session #${sessionCount} complete`));
          console.log(chalk.gray(`   Total: ${persona.state.totalLikes} likes, ${persona.state.totalFollows} follows, ${persona.state.totalComments} comments, ${persona.state.totalPosts} posts`));
        },
      });
    } catch (error) {
      console.error(chalk.red(`\n❌ ${error.message}`));
      process.exitCode = 1;
    }
  });

personaCmd
  .command('status <personaId>')
  .description('Show detailed status and stats for a persona')
  .action(async (personaId) => {
    try {
      const { loadPersona } = await import('../personaEngine.js');
      const persona = loadPersona(personaId);

      console.log(chalk.bold(`\n🤖 ${persona.name} — Status Report\n`));
      console.log(chalk.cyan('Identity'));
      console.log(`  ID: ${persona.id}`);
      console.log(`  Preset: ${persona.preset}`);
      console.log(`  Created: ${new Date(persona.createdAt).toLocaleString()}`);
      console.log();

      console.log(chalk.cyan('Niche'));
      console.log(`  Topics: ${persona.niche.topics.join(', ')}`);
      console.log(`  Search terms: ${persona.niche.searchTerms.length}`);
      console.log(`  Target accounts: ${persona.niche.targetAccounts.join(', ') || 'none'}`);
      console.log();

      console.log(chalk.cyan('Strategy'));
      console.log(`  Growth: ${persona.strategy.preset}`);
      console.log(`  Activity: ${persona.activityPattern.preset}`);
      console.log(`  Daily limits: ${persona.strategy.dailyLimits.follows} follows, ${persona.strategy.dailyLimits.likes} likes, ${persona.strategy.dailyLimits.comments} comments`);
      console.log();

      console.log(chalk.cyan('Lifetime Stats'));
      console.log(`  Sessions: ${persona.state.totalSessions}`);
      console.log(`  Follows: ${persona.state.totalFollows}`);
      console.log(`  Likes: ${persona.state.totalLikes}`);
      console.log(`  Comments: ${persona.state.totalComments}`);
      console.log(`  Posts: ${persona.state.totalPosts}`);
      console.log(`  Searches: ${persona.state.totalSearches}`);
      console.log(`  Last active: ${persona.state.lastSessionAt ? new Date(persona.state.lastSessionAt).toLocaleString() : 'never'}`);
      console.log();

      const followedCount = Object.keys(persona.state.followedUsers || {}).length;
      console.log(chalk.cyan('Follow Graph'));
      console.log(`  Users followed: ${followedCount}`);
      console.log(`  Current followers: ${persona.state.currentFollowers}`);
      console.log(`  Target: ${persona.goals.targetFollowers.toLocaleString()}`);
      console.log();
    } catch (error) {
      console.error(chalk.red(`❌ ${error.message}`));
      process.exitCode = 1;
    }
  });

personaCmd
  .command('delete <personaId>')
  .description('Delete a saved persona')
  .action(async (personaId) => {
    try {
      const { deletePersona } = await import('../personaEngine.js');
      const { confirm } = await inquirer.prompt([{
        type: 'confirm',
        name: 'confirm',
        message: `Delete persona ${personaId}? This cannot be undone.`,
        default: false,
      }]);

      if (confirm) {
        deletePersona(personaId);
        console.log(chalk.green(`✅ Persona ${personaId} deleted`));
      }
    } catch (error) {
      console.error(chalk.red(`❌ ${error.message}`));
      process.exitCode = 1;
    }
  });

personaCmd
  .command('edit <personaId>')
  .description('Edit persona configuration')
  .option('--topics <topics>', 'Set topics (comma-separated)')
  .option('--search-terms <terms>', 'Set search terms (comma-separated)')
  .option('--target-accounts <accounts>', 'Set target accounts (comma-separated)')
  .option('--strategy <strategy>', 'Set growth strategy')
  .option('--activity <pattern>', 'Set activity pattern')
  .action(async (personaId, options) => {
    try {
      const { loadPersona, savePersona, ENGAGEMENT_STRATEGIES, ACTIVITY_PATTERNS } = await import('../personaEngine.js');
      const persona = loadPersona(personaId);

      if (options.topics) {
        persona.niche.topics = options.topics.split(',').map(t => t.trim());
      }
      if (options.searchTerms) {
        persona.niche.searchTerms = options.searchTerms.split(',').map(t => t.trim());
      }
      if (options.targetAccounts) {
        persona.niche.targetAccounts = options.targetAccounts.split(',').map(t => t.trim().replace('@', ''));
      }
      if (options.strategy && ENGAGEMENT_STRATEGIES[options.strategy]) {
        persona.strategy = { preset: options.strategy, ...ENGAGEMENT_STRATEGIES[options.strategy] };
      }
      if (options.activity && ACTIVITY_PATTERNS[options.activity]) {
        persona.activityPattern = { preset: options.activity, ...ACTIVITY_PATTERNS[options.activity] };
      }

      persona.updatedAt = new Date().toISOString();
      savePersona(persona);
      console.log(chalk.green(`✅ Persona "${persona.name}" updated`));
    } catch (error) {
      console.error(chalk.red(`❌ ${error.message}`));
      process.exitCode = 1;
    }
  });

// ============================================================================
// 09-A: History & Time-Series Analytics
// ============================================================================

program
  .command('history <username>')
  .description('View account history over time')
  .option('-d, --days <n>', 'Number of days to look back', '30')
  .option('-i, --interval <interval>', 'Grouping interval: hour, day, week', 'day')
  .option('-f, --format <format>', 'Export format: json, csv', 'json')
  .option('--export <path>', 'Export to file')
  .action(async (username, options) => {
    try {
      const { getAccountHistory, exportHistory } = await import('../analytics/historyStore.js');
      const from = new Date(Date.now() - parseInt(options.days) * 86400000).toISOString();
      const data = getAccountHistory(username, { from, interval: options.interval });
      if (options.export) {
        const exported = exportHistory(username, options.format);
        const fs = await import('fs/promises');
        await fs.writeFile(options.export, exported);
        console.log(chalk.green(`✅ Exported ${data.length} snapshots to ${options.export}`));
      } else {
        console.log(JSON.stringify(data, null, 2));
      }
    } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exitCode = 1; }
  });

program
  .command('snapshot <username>')
  .description('Start auto-snapshotting an account')
  .option('-i, --interval <minutes>', 'Snapshot interval in minutes', '60')
  .action(async (username, options) => {
    try {
      const { startAutoSnapshot } = await import('../analytics/autoSnapshot.js');
      const result = startAutoSnapshot(username, parseInt(options.interval));
      console.log(chalk.green(`✅ Auto-snapshot started for @${username} every ${options.interval}m`));
      console.log(chalk.dim('Press Ctrl+C to stop'));
      await new Promise(() => {}); // Keep alive
    } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exitCode = 1; }
  });

// ============================================================================
// 09-B: Audience Overlap
// ============================================================================

program
  .command('audience <username1> <username2>')
  .description('Analyze follower overlap between two accounts')
  .option('--max <n>', 'Max followers to fetch per account', '5000')
  .action(async (username1, username2, options) => {
    try {
      const { analyzeOverlap } = await import('../analytics/audienceOverlap.js');
      const spin = ora('Analyzing audience overlap...').start();
      const result = await analyzeOverlap(username1, username2, { maxFollowers: parseInt(options.max) });
      if (!result.accountA?.followerCount && !result.accountB?.followerCount) {
        spin.fail('No followers returned for either account');
        throw new Error(`X returned no followers for @${username1} or @${username2}. ${AUTH_HINT}`);
      }
      spin.succeed('Overlap analysis complete');
      console.log(`\n${chalk.bold('Overlap:')} ${result.shared.count} users (${result.shared.percentage}%)`);
      console.log(`${chalk.blue('@' + username1)} unique: ${result.uniqueToA.count} of ${result.accountA.followerCount}`);
      console.log(`${chalk.blue('@' + username2)} unique: ${result.uniqueToB.count} of ${result.accountB.followerCount}`);
    } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exitCode = 1; }
  });

// ============================================================================
// 09-C: Follower CRM
// ============================================================================

const crmCmd = program.command('crm').description('Follower CRM — tags, scores, segments');

crmCmd.command('sync <username>').description('Sync followers to CRM').action(async (username) => {
  try {
    const { syncFollowers } = await import('../analytics/followerCRM.js');
    const spin = ora('Syncing followers...').start();
    const result = await syncFollowers(username);
    spin.succeed(`Synced: ${result.added} added, ${result.updated} updated`);
  } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exitCode = 1; }
});

crmCmd.command('tag <username> <tag>').description('Tag a contact').action(async (username, tag) => {
  try {
    const { tagContact } = await import('../analytics/followerCRM.js');
    tagContact(username, tag);
    console.log(chalk.green(`✅ Tagged @${username} with "${tag}"`));
  } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exitCode = 1; }
});

crmCmd.command('search <query>').description('Search contacts').action(async (query) => {
  try {
    const { searchContacts } = await import('../analytics/followerCRM.js');
    const results = searchContacts(query);
    console.log(JSON.stringify(results.slice(0, 20), null, 2));
  } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exitCode = 1; }
});

crmCmd.command('score').description('Auto-score all contacts').action(async () => {
  try {
    const { autoScore } = await import('../analytics/followerCRM.js');
    const result = autoScore();
    console.log(chalk.green(`✅ Scored ${result.scored} contacts`));
  } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exitCode = 1; }
});

crmCmd.command('segment <name>').description('Get segment members').action(async (name) => {
  try {
    const { getSegment } = await import('../analytics/followerCRM.js');
    const members = getSegment(name);
    console.log(JSON.stringify(members, null, 2));
  } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exitCode = 1; }
});

// ============================================================================
// 09-D: Bulk Operations
// ============================================================================

program
  .command('bulk <action> <file>')
  .description('Bulk follow/unfollow/block/mute/scrape from CSV/JSON/TXT')
  .option('--delay <ms>', 'Delay between actions', '2000')
  .option('--dry-run', 'Preview without executing')
  .option('--resume', 'Resume from last checkpoint')
  .action(async (action, file, options) => {
    try {
      const { parseBulkInput, bulkExecute, bulkScrape } = await import('../bulk/bulkOperations.js');
      const usernames = await parseBulkInput(file);
      console.log(chalk.blue(`📋 Loaded ${usernames.length} usernames from ${file}`));
      if (action === 'scrape') {
        const result = await bulkScrape(usernames, { delayMs: parseInt(options.delay, 10) || 1500, dryRun: options.dryRun });
        if (result.error) throw new Error(result.error);
        const failed = (result.results || []).filter((r) => r?.error).length;
        const scraped = (result.results?.length || 0) - failed;
        if (failed > 0 || scraped === 0) {
          console.error(chalk.yellow(`⚠️  Scraped ${scraped} profiles, ${failed} failed`));
          process.exitCode = 1;
        } else {
          console.log(chalk.green(`✅ Scraped ${scraped} profiles`));
        }
      } else {
        const result = await bulkExecute(usernames, action, {
          delayMs: parseInt(options.delay, 10) || 2000,
          dryRun: options.dryRun,
          resume: options.resume,
        });
        if (result.error) {
          console.error(chalk.red(`❌ ${result.error}`));
          process.exitCode = 1;
        } else {
          const already = result.alreadyFollowing ? `, ${result.alreadyFollowing} already done` : '';
          const line = `Bulk ${action}: ${result.succeeded} succeeded, ${result.failed} failed${already}`;
          if (result.failed > 0) {
            console.error(chalk.yellow(`⚠️  ${line}`));
            process.exitCode = 1;
          } else {
            console.log(chalk.green(`✅ ${line}`));
          }
        }
      }
    } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exitCode = 1; } finally {
      // bulkExecute closes the browser it opened; this covers the paths that
      // throw before it gets the chance, so the CLI never hangs on a live
      // Puppeteer singleton after printing its summary.
      if (action !== 'scrape' && !options.dryRun) {
        try {
          const { closeBrowser } = await import('../mcp/local-tools.js');
          await closeBrowser();
        } catch { /* nothing to close */ }
      }
    }
  });

// ============================================================================
// 09-F: Scheduler
// ============================================================================

const schedCmd = program.command('schedule').description('Cron-based task scheduler');

schedCmd.command('add <name> <cron>').description('Add scheduled job').option('-c, --command <cmd>', 'Command to run').action(async (name, cron, options) => {
  try {
    const { getScheduler } = await import('../scheduler/scheduler.js');
    const scheduler = getScheduler();
    await scheduler.load();
    scheduler.addJob({ name, cron, command: options.command || 'echo "Job: ' + name + '"' });
    console.log(chalk.green(`✅ Job "${name}" scheduled: ${cron}`));
  } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exitCode = 1; }
});

schedCmd.command('list').description('List all jobs').action(async () => {
  try {
    const { getScheduler } = await import('../scheduler/scheduler.js');
    const scheduler = getScheduler();
    await scheduler.load();
    const jobs = scheduler.listJobs();
    if (jobs.length === 0) { console.log(chalk.dim('No scheduled jobs')); return; }
    jobs.forEach(j => console.log(`  ${j.enabled ? '🟢' : '🔴'} ${j.name}  ${chalk.dim(j.cron)}  ${chalk.dim('Next: ' + (j.nextRun || '—'))}`));
  } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exitCode = 1; }
});

schedCmd.command('remove <name>').description('Remove a scheduled job').action(async (name) => {
  try {
    const { getScheduler } = await import('../scheduler/scheduler.js');
    const scheduler = getScheduler();
    await scheduler.load();
    const result = scheduler.removeJob(name);
    if (result?.error) { console.error(chalk.red(`❌ ${result.error}`)); process.exitCode = 1; }
    else console.log(chalk.green(`✅ Job "${name}" removed`));
  } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exitCode = 1; }
});

schedCmd.command('run <name>').description('Run a job immediately').action(async (name) => {
  try {
    const { getScheduler } = await import('../scheduler/scheduler.js');
    const scheduler = getScheduler();
    await scheduler.load();
    const result = await scheduler.runJobNow(name);
    // The runner reports a failed command as `status: 'failed'`, not `error`.
    if (result?.error || result?.status === 'failed') {
      const detail = typeof result.error === 'string' ? result.error : `exit code ${result.exitCode ?? 'unknown'}`;
      console.error(chalk.red(`❌ Job "${name}" failed: ${String(detail).trim()}`));
      process.exitCode = 1;
    } else console.log(chalk.green(`✅ Job "${name}" executed`));
  } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exitCode = 1; }
});

// ============================================================================
// 09-H: Evergreen Content Recycler
// ============================================================================

program
  .command('evergreen <username>')
  .description('Find and recycle top-performing evergreen tweets')
  .option('--min-likes <n>', 'Min likes threshold', '50')
  .option('--min-age <days>', 'Min age in days', '30')
  .option('--analyze', 'Only analyze, don\'t queue')
  .action(async (username, options) => {
    try {
      const { analyzeEvergreenCandidates, createEvergreenQueue } = await import('../automation/evergreenRecycler.js');
      const spin = ora('Analyzing evergreen candidates...').start();
      const candidates = await analyzeEvergreenCandidates(username, {
        minLikes: parseInt(options.minLikes), minAgeDays: parseInt(options.minAge),
      });
      spin.succeed(`Found ${candidates.length} evergreen candidates`);
      candidates.slice(0, 5).forEach((t, i) => {
        console.log(`  ${i + 1}. ${chalk.dim(t.text?.substring(0, 60))}... (${t.likes} ❤️)`);
      });
      if (!options.analyze && candidates.length > 0) {
        await createEvergreenQueue(username, candidates);
        console.log(chalk.green(`✅ Evergreen queue created with ${candidates.length} tweets`));
      }
    } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exitCode = 1; }
  });

// ============================================================================
// 09-I: RSS Monitor
// ============================================================================

const rssCmd = program.command('rss').description('RSS feed monitoring & auto-posting');

rssCmd.command('add <name> <url>').description('Add an RSS feed').option('-t, --template <template>', 'Post template', '📰 {title}\n\n{link}').action(async (name, url, options) => {
  try {
    const { addFeed } = await import('../automation/rssMonitor.js');
    addFeed({ name, url, template: options.template });
    console.log(chalk.green(`✅ Feed "${name}" added`));
  } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exitCode = 1; }
});

rssCmd.command('list').description('List all feeds').action(async () => {
  try {
    const { listFeeds } = await import('../automation/rssMonitor.js');
    const feeds = listFeeds();
    if (feeds.length === 0) { console.log(chalk.dim('No feeds configured')); return; }
    feeds.forEach(f => console.log(`  ${f.enabled ? '🟢' : '🔴'} ${f.name}  ${chalk.dim(f.url)}`));
  } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exitCode = 1; }
});

rssCmd.command('check [name]').description('Check feeds for new items').action(async (name) => {
  try {
    const { checkFeed, checkAllFeeds } = await import('../automation/rssMonitor.js');
    const spin = ora('Checking feeds...').start();
    const result = name ? await checkFeed(name) : await checkAllFeeds();
    const count = name ? result.newItems : result.reduce((s, r) => s + r.newItems, 0);
    spin.succeed(`Found ${count} new items`);
  } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exitCode = 1; }
});

rssCmd.command('drafts').description('View draft posts from feeds').action(async () => {
  try {
    const { getDrafts } = await import('../automation/rssMonitor.js');
    const drafts = getDrafts();
    if (drafts.length === 0) { console.log(chalk.dim('No drafts')); return; }
    drafts.forEach((d, i) => console.log(`  ${i + 1}. ${chalk.dim(d.text?.substring(0, 80))}...`));
  } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exitCode = 1; }
});

// ============================================================================
// 09-J: AI Content Optimizer
// ============================================================================

program
  .command('optimize <text>')
  .description('AI-optimize a tweet for engagement')
  .option('--goal <goal>', 'Optimization goal: engagement, clarity, growth, viral', 'engagement')
  .action(async (text, options) => {
    try {
      const { optimizeTweet } = await import('../ai/contentOptimizer.js');
      const spin = ora('Optimizing...').start();
      const result = await optimizeTweet(text, { goal: options.goal });
      spin.succeed('Optimized!');
      console.log(`\n${chalk.bold('Original:')} ${text}`);
      console.log(`${chalk.bold('Optimized:')} ${result.optimized}`);
      if (result.suggestions?.length) {
        console.log(`\n${chalk.bold('Tips:')}`);
        result.suggestions.forEach(s => console.log(`  💡 ${s}`));
      }
    } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exitCode = 1; }
  });

program
  .command('hashtags <text>')
  .description('Suggest hashtags for tweet text')
  .option('-n, --count <n>', 'Number of hashtags', '5')
  .action(async (text, options) => {
    try {
      const { suggestHashtags } = await import('../ai/contentOptimizer.js');
      const result = await suggestHashtags(text, { count: parseInt(options.count) });
      console.log(`${chalk.bold('Suggested hashtags:')}`);
      result.hashtags?.forEach(h => console.log(`  #${h}`));
    } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exitCode = 1; }
  });

program
  .command('predict <text>')
  .description('Predict tweet performance')
  .action(async (text) => {
    try {
      const { predictPerformance } = await import('../ai/contentOptimizer.js');
      const result = await predictPerformance(text);
      console.log(`\n${chalk.bold('Performance Prediction:')}`);
      console.log(`  Score: ${result.score}/100`);
      console.log(`  Reach: ${result.estimatedReach || '—'}`);
      if (result.strengths?.length) result.strengths.forEach(s => console.log(`  ✅ ${s}`));
      if (result.weaknesses?.length) result.weaknesses.forEach(w => console.log(`  ⚠️  ${w}`));
    } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exitCode = 1; }
  });

program
  .command('variations <text>')
  .description('Generate tweet variations')
  .option('-n, --count <n>', 'Number of variations', '3')
  .action(async (text, options) => {
    try {
      const { generateVariations } = await import('../ai/contentOptimizer.js');
      const result = await generateVariations(text, parseInt(options.count));
      console.log(`${chalk.bold('Variations:')}`);
      result.forEach((v, i) => console.log(`\n  ${i + 1}. ${v}`));
    } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exitCode = 1; }
  });

// ============================================================================
// 09-L: Notifications
// ============================================================================

const notifyCmd = program.command('notify').description('Notification hub — Email, Slack, Discord, Telegram');

notifyCmd.command('test <channel>').description('Send a test notification').action(async (channel) => {
  try {
    const { getNotifier } = await import('../notifications/notifier.js');
    const notifier = await getNotifier();
    const result = await notifier.test(channel);
    console.log(chalk.green(`✅ Test notification sent to ${channel}`));
    console.log(JSON.stringify(result, null, 2));
  } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exitCode = 1; }
});

notifyCmd.command('send <message>').description('Send notification to all channels').option('-t, --title <title>', 'Notification title', 'XActions Alert').option('-s, --severity <level>', 'info, warning, critical', 'info').action(async (message, options) => {
  try {
    const { getNotifier } = await import('../notifications/notifier.js');
    const notifier = await getNotifier();
    const result = await notifier.send({ title: options.title, message, severity: options.severity });
    console.log(chalk.green('✅ Notification sent'));
    console.log(JSON.stringify(result, null, 2));
  } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exitCode = 1; }
});

notifyCmd.command('configure').description('Configure notification channels interactively').action(async () => {
  try {
    const { getNotifier } = await import('../notifications/notifier.js');
    const notifier = await getNotifier();
    const { channel } = await inquirer.prompt([{ type: 'select', name: 'channel', message: 'Configure which channel?', choices: ['slack', 'discord', 'telegram', 'email'] }]);
    if (channel === 'slack' || channel === 'discord') {
      const { webhookUrl } = await inquirer.prompt([{ type: 'input', name: 'webhookUrl', message: `${channel} webhook URL:` }]);
      notifier.configure({ [channel]: { enabled: true, webhookUrl } });
    } else if (channel === 'telegram') {
      const { botToken } = await inquirer.prompt([{ type: 'input', name: 'botToken', message: 'Telegram bot token:' }]);
      const { chatId } = await inquirer.prompt([{ type: 'input', name: 'chatId', message: 'Telegram chat ID:' }]);
      notifier.configure({ telegram: { enabled: true, botToken, chatId } });
    } else if (channel === 'email') {
      const { host } = await inquirer.prompt([{ type: 'input', name: 'host', message: 'SMTP host:' }]);
      const { user } = await inquirer.prompt([{ type: 'input', name: 'user', message: 'SMTP user:' }]);
      const { pass } = await inquirer.prompt([{ type: 'password', name: 'pass', message: 'SMTP password:' }]);
      const { to } = await inquirer.prompt([{ type: 'input', name: 'to', message: 'Send to email:' }]);
      notifier.configure({ email: { enabled: true, smtp: { host, user, pass }, to } });
    }
    console.log(chalk.green(`✅ ${channel} configured`));
  } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exitCode = 1; }
});

// ============================================================================
// 09-M: Dataset Management
// ============================================================================

const datasetCmd = program.command('dataset').description('Manage scraping datasets (Apify-style)');

datasetCmd.command('list').description('List all datasets').action(async () => {
  try {
    const { listDatasets } = await import('../scraping/paginationEngine.js');
    const datasets = await listDatasets();
    if (datasets.length === 0) { console.log(chalk.dim('No datasets')); return; }
    datasets.forEach(d => console.log(`  📦 ${d.name}  ${chalk.dim(`${d.itemCount} items, ${d.size}`)}`));
  } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exitCode = 1; }
});

datasetCmd.command('export <name>').description('Export dataset').option('-f, --format <format>', 'json, csv, jsonl', 'json').option('-o, --output <path>', 'Output file path').action(async (name, options) => {
  try {
    const { DatasetStore } = await import('../scraping/paginationEngine.js');
    const ds = new DatasetStore(name);
    const data = await ds.export(options.format);
    if (options.output) {
      const fs = await import('fs/promises');
      await fs.writeFile(options.output, data);
      console.log(chalk.green(`✅ Exported to ${options.output}`));
    } else {
      console.log(data);
    }
  } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exitCode = 1; }
});

datasetCmd.command('delete <name>').description('Delete a dataset').action(async (name) => {
  try {
    const { DatasetStore } = await import('../scraping/paginationEngine.js');
    const ds = new DatasetStore(name);
    await ds.delete();
    console.log(chalk.green(`✅ Dataset "${name}" deleted`));
  } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exitCode = 1; }
});

// ============================================================================
// 09-N: Team Management
// ============================================================================

const teamCmd = program.command('team').description('Team & multi-user management');

teamCmd.command('create <name>').description('Create a new team').option('-u, --owner <username>', 'Owner username').action(async (name, options) => {
  try {
    const { createTeam } = await import('../auth/teamManager.js');
    const result = await createTeam(name, options.owner || 'default');
    console.log(chalk.green(`✅ Team "${name}" created (ID: ${result.id})`));
  } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exitCode = 1; }
});

teamCmd.command('invite <teamId> <email>').description('Invite user to team').option('-r, --role <role>', 'Role: admin, member, viewer', 'member').action(async (teamId, email, options) => {
  try {
    const { inviteUser } = await import('../auth/teamManager.js');
    const result = await inviteUser(teamId, email, options.role);
    console.log(chalk.green(`✅ Invite sent to ${email} as ${options.role}`));
    console.log(chalk.dim(`Token: ${result.token}`));
  } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exitCode = 1; }
});

teamCmd.command('members <teamId>').description('List team members').action(async (teamId) => {
  try {
    const { listTeamMembers } = await import('../auth/teamManager.js');
    const members = await listTeamMembers(teamId);
    if (members.error) { console.error(chalk.red(members.error)); process.exitCode = 1; return; }
    members.forEach(m => console.log(`  ${m.role === 'owner' ? '👑' : '👤'} @${m.username}  ${chalk.dim(m.role)}`));
  } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exitCode = 1; }
});

teamCmd.command('activity <teamId>').description('View team activity log').option('-l, --limit <n>', 'Max entries', '20').action(async (teamId, options) => {
  try {
    const { getActivityLog } = await import('../auth/teamManager.js');
    const log = await getActivityLog(teamId, { limit: parseInt(options.limit) });
    log.forEach(a => console.log(`  ${chalk.dim(a.timestamp.split('T')[0])} @${chalk.blue(a.user)} ${a.action} ${JSON.stringify(a.target)}`));
  } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exitCode = 1; }
});

// ============================================================================
// 09-P: Import/Export Compatibility
// ============================================================================

program
  .command('import <file>')
  .description('Import data from Apify, Phantombuster, or CSV')
  .option('--from <source>', 'Source format: apify, phantombuster, auto', 'auto')
  .option('-o, --output <path>', 'Save normalized output to file')
  .action(async (file, options) => {
    try {
      const { importData } = await import('../compat/apifyAdapter.js');
      const result = await importData(file, options.from);
      console.log(chalk.green(`✅ Imported ${result.items.length} items (type: ${result.type})`));
      if (result.unmappedFields?.length) {
        console.log(chalk.yellow(`⚠️  Unmapped fields: ${result.unmappedFields.join(', ')}`));
      }
      if (options.output) {
        const fs = await import('fs/promises');
        await fs.writeFile(options.output, JSON.stringify(result.items, null, 2));
        console.log(chalk.green(`Saved to ${options.output}`));
      }
    } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exitCode = 1; }
  });

program
  .command('export-data <file>')
  .description('Export data in external tool format')
  .option('--to <target>', 'Target format: apify, phantombuster, socialblade, csv', 'csv')
  .option('--type <type>', 'Data type: profile, tweet, followers', 'profile')
  .option('-o, --output <path>', 'Output file path')
  .action(async (file, options) => {
    try {
      const { exportData } = await import('../compat/apifyAdapter.js');
      const fs = await import('fs/promises');
      const data = JSON.parse(await fs.readFile(file, 'utf-8'));
      const output = exportData(data, options.to, options.type);
      if (options.output) {
        await fs.writeFile(options.output, output);
        console.log(chalk.green(`✅ Exported to ${options.output} (${options.to} format)`));
      } else {
        console.log(output);
      }
    } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exitCode = 1; }
  });

program
  .command('convert <file>')
  .description('Convert between Apify/Phantombuster/CSV formats')
  .option('--from <source>', 'Source: apify, phantombuster', 'apify')
  .option('--to <target>', 'Target: apify, phantombuster, csv', 'csv')
  .option('-o, --output <path>', 'Output file path')
  .action(async (file, options) => {
    try {
      const { convertFormat } = await import('../compat/apifyAdapter.js');
      const fs = await import('fs/promises');
      const data = await fs.readFile(file, 'utf-8');
      const output = convertFormat(data.startsWith('[') ? JSON.parse(data) : data, options.from, options.to);
      if (options.output) {
        await fs.writeFile(options.output, output);
        console.log(chalk.green(`✅ Converted ${options.from} → ${options.to}, saved to ${options.output}`));
      } else {
        console.log(output);
      }
    } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exitCode = 1; }
  });

// ============================================================================
// Agent — Thought Leader Agent commands
// ============================================================================

const agentCmd = program.command('agent').description('24/7 LLM-powered thought leadership agent');

agentCmd
  .command('start')
  .description('Start the thought leader agent')
  .option('-c, --config <path>', 'Config file path', 'data/agent-config.json')
  .action(async (options) => {
    try {
      const { ThoughtLeaderAgent } = await import('../agents/thoughtLeaderAgent.js');
      const config = ThoughtLeaderAgent.loadConfig(options.config);
      const agent = new ThoughtLeaderAgent(config);

      const shutdown = async () => { await agent.stop(); process.exit(0); };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);

      await agent.start();
    } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exit(1); }
  });

agentCmd
  .command('test')
  .description('Run the agent for 5 minutes (test mode)')
  .option('-c, --config <path>', 'Config file path', 'data/agent-config.json')
  .action(async (options) => {
    try {
      const { ThoughtLeaderAgent } = await import('../agents/thoughtLeaderAgent.js');
      const config = ThoughtLeaderAgent.loadConfig(options.config);
      const agent = new ThoughtLeaderAgent(config);

      setTimeout(async () => {
        console.log('\n⏰ Test time limit reached');
        await agent.stop();
        process.exit(0);
      }, 5 * 60000);

      await agent.start();
    } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exit(1); }
  });

agentCmd
  .command('login')
  .description('Open browser for manual X.com login (saves session cookies)')
  .action(async () => {
    try {
      const { BrowserDriver } = await import('../agents/browserDriver.js');
      console.log(chalk.cyan('🔑 Login mode — browser will open for manual authentication'));
      const driver = new BrowserDriver({ headless: false, sessionPath: 'data/session.json' });
      await driver.launch();
      await driver.navigate('https://x.com/login');
      console.log(chalk.yellow('👉 Log in manually, then press Enter in this terminal...'));
      await new Promise((resolve) => { process.stdin.once('data', resolve); });
      await driver.saveSession();
      await driver.close();
      console.log(chalk.green('✅ Session saved! You can now run: xactions agent start'));
    } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exit(1); }
  });

agentCmd
  .command('setup')
  .description('Interactive setup wizard for first-time configuration')
  .action(async () => {
    try {
      const { runSetup } = await import('../agents/setup.js');
      await runSetup();
    } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exit(1); }
  });

agentCmd
  .command('status')
  .description('Show current agent status and today\'s metrics')
  .option('-c, --config <path>', 'Config file path', 'data/agent-config.json')
  .action(async (options) => {
    try {
      const { AgentDatabase } = await import('../agents/database.js');
      const db = new AgentDatabase('data/agent.db');
      const summary = db.getTodaySummary();
      const llmCost = db.getLLMCostReport(1);
      db.close();

      console.log(chalk.cyan.bold('\n📊 Agent Status — Today'));
      console.log(`  ❤️  Likes:    ${summary.likes || 0}`);
      console.log(`  ➕ Follows:  ${summary.follows || 0}`);
      console.log(`  💬 Comments: ${summary.comments || 0}`);
      console.log(`  ✍️  Posts:    ${summary.posts || 0}`);
      console.log(`  🔖 Bookmarks: ${summary.bookmarks || 0}`);
      console.log(`  🔁 Retweets:  ${summary.retweets || 0}`);
      if (llmCost?.totalCost) {
        console.log(`  🧠 LLM cost:  $${llmCost.totalCost.toFixed(4)}`);
      }
      console.log('');
    } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exitCode = 1; }
  });

agentCmd
  .command('report')
  .description('Generate a growth report for the last N days')
  .option('-d, --days <n>', 'Number of days', '7')
  .action(async (options) => {
    try {
      const { AgentDatabase } = await import('../agents/database.js');
      const db = new AgentDatabase('data/agent.db');
      const report = db.getGrowthReport(parseInt(options.days));
      const llmCost = db.getLLMCostReport(parseInt(options.days));
      db.close();

      console.log(chalk.cyan.bold(`\n📈 Growth Report — Last ${options.days} days`));
      if (report && report.length > 0) {
        for (const day of report) {
          console.log(`  ${day.date}: ❤️ ${day.likes || 0} | ➕ ${day.follows || 0} | 💬 ${day.comments || 0} | ✍️ ${day.posts || 0}`);
        }
      } else {
        console.log('  No data yet. Run the agent first!');
      }
      if (llmCost?.totalCost) {
        console.log(`\n  🧠 Total LLM cost: $${llmCost.totalCost.toFixed(4)}`);
      }
      console.log('');
    } catch (error) { console.error(chalk.red(`❌ ${error.message}`)); process.exitCode = 1; }
  });

// ============================================================================
// Client Commands (HTTP-only, no Puppeteer — faster)
// ============================================================================

const clientCmd = program
  .command('client')
  .description('HTTP-only Twitter client (fast, no browser needed)');

clientCmd
  .command('login')
  .description('Log in and save cookies for HTTP client')
  .action(async () => {
    const spinner = ora();
    try {
      const { Scraper } = await import('../client/index.js');

      const answers = await inquirer.prompt([
        { type: 'input', name: 'username', message: 'Twitter username:' },
        { type: 'password', name: 'password', message: 'Password:' },
        { type: 'input', name: 'email', message: 'Email (for verification):', default: '' },
      ]);

      spinner.start('Logging in...');
      console.log(chalk.yellow('\n⚠️  Username/password login not yet available in HTTP client.'));
      console.log(chalk.yellow('    Please export cookies from your browser and save to:'));
      const cookiePath = path.join(CONFIG_DIR, 'cookies.json');
      console.log(chalk.cyan(`    ${cookiePath}`));
      console.log(chalk.gray('\n    Format: [{\"name\":\"auth_token\",\"value\":\"...\"},...]'));
      spinner.stop();
    } catch (error) {
      spinner.fail(chalk.red(`Login failed: ${error.message}`));
      process.exitCode = 1;
    }
  });

clientCmd
  .command('profile <username>')
  .description('Get a user profile (HTTP client)')
  .action(async (username) => {
    const spinner = ora(`Fetching profile @${username}...`).start();
    try {
      const { Scraper } = await import('../client/index.js');
      const scraper = new Scraper();
      const cookiePath = path.join(CONFIG_DIR, 'cookies.json');
      await loadOptionalCookies(scraper, cookiePath);

      const profile = await scraper.getProfile(username);
      spinner.stop();

      console.log(chalk.bold.cyan(`\n  ${profile.name}`), chalk.gray(`@${profile.username}`));
      if (profile.bio) console.log(chalk.white(`  ${profile.bio}`));
      if (profile.location) console.log(chalk.gray(`  📍 ${profile.location}`));
      if (profile.website) console.log(chalk.gray(`  🔗 ${profile.website}`));
      console.log('');
      console.log(`  ${chalk.bold(formatNumber(profile.followersCount))} followers  ·  ${chalk.bold(formatNumber(profile.followingCount))} following  ·  ${chalk.bold(formatNumber(profile.tweetCount))} tweets`);
      if (profile.isBlueVerified) console.log(chalk.blue('  ✓ Blue verified'));
      console.log('');
    } catch (error) {
      spinner.fail(chalk.red(`Failed: ${error.message}`));
      process.exitCode = 1;
    }
  });

clientCmd
  .command('tweet <tweetId>')
  .description('Get a single tweet by ID (HTTP client)')
  .action(async (tweetId) => {
    const spinner = ora('Fetching tweet...').start();
    try {
      const { Scraper } = await import('../client/index.js');
      const scraper = new Scraper();
      const cookiePath = path.join(CONFIG_DIR, 'cookies.json');
      await loadOptionalCookies(scraper, cookiePath);

      const tweet = await scraper.getTweet(tweetId);
      spinner.stop();

      console.log(chalk.bold.cyan(`\n  @${tweet.username}`), chalk.gray(tweet.timeParsed ? tweet.timeParsed.toLocaleString() : ''));
      console.log(chalk.white(`  ${tweet.fullText}`));
      console.log('');
      console.log(`  ❤️  ${tweet.likes}  🔁 ${tweet.retweets}  💬 ${tweet.replies}  👀 ${tweet.views}`);
      console.log(chalk.gray(`  https://x.com/${tweet.username}/status/${tweet.id}`));
      console.log('');
    } catch (error) {
      spinner.fail(chalk.red(`Failed: ${error.message}`));
      process.exitCode = 1;
    }
  });

clientCmd
  .command('search <query>')
  .description('Search tweets (HTTP client)')
  .option('-c, --count <n>', 'Number of results', '20')
  .option('-m, --mode <mode>', 'Search mode: Top, Latest, Photos, Videos', 'Latest')
  .action(async (query, options) => {
    const spinner = ora(`Searching "${query}"...`).start();
    try {
      const { Scraper } = await import('../client/index.js');
      const scraper = new Scraper();
      const cookiePath = path.join(CONFIG_DIR, 'cookies.json');
      await loadOptionalCookies(scraper, cookiePath);

      const count = parseInt(options.count, 10) || 20;
      const tweets = [];
      for await (const tweet of scraper.searchTweets(query, count, options.mode)) {
        tweets.push(tweet);
      }
      spinner.stop();

      if (tweets.length === 0) {
        console.log(chalk.yellow('\n  No results found.\n'));
        return;
      }

      console.log(chalk.bold.cyan(`\n  Found ${tweets.length} tweets:\n`));
      for (const tweet of tweets) {
        console.log(chalk.bold(`  @${tweet.username}`), chalk.gray(tweet.timeParsed ? tweet.timeParsed.toLocaleString() : ''));
        console.log(chalk.white(`  ${tweet.fullText.slice(0, 200)}${tweet.fullText.length > 200 ? '...' : ''}`));
        console.log(chalk.gray(`  ❤️  ${tweet.likes}  🔁 ${tweet.retweets}  💬 ${tweet.replies}`));
        console.log('');
      }
    } catch (error) {
      spinner.fail(chalk.red(`Failed: ${error.message}`));
      process.exitCode = 1;
    }
  });

clientCmd
  .command('post <text>')
  .description('Post a tweet (HTTP client, requires auth cookies)')
  .action(async (text) => {
    const spinner = ora('Posting tweet...').start();
    try {
      const { Scraper } = await import('../client/index.js');
      const scraper = new Scraper();
      const cookiePath = path.join(CONFIG_DIR, 'cookies.json');
      await scraper.loadCookies(cookiePath);

      const tweet = await scraper.sendTweet(text);
      spinner.succeed(chalk.green('Tweet posted!'));
      console.log(chalk.cyan(`  https://x.com/${tweet.username}/status/${tweet.id}\n`));
    } catch (error) {
      spinner.fail(chalk.red(`Failed: ${error.message}`));
      process.exitCode = 1;
    }
  });

clientCmd
  .command('followers <username>')
  .description('List followers (HTTP client)')
  .option('-c, --count <n>', 'Number of followers', '100')
  .action(async (username, options) => {
    const spinner = ora(`Fetching followers of @${username}...`).start();
    try {
      const { Scraper } = await import('../client/index.js');
      const scraper = new Scraper();
      const cookiePath = path.join(CONFIG_DIR, 'cookies.json');
      await loadOptionalCookies(scraper, cookiePath);

      const profile = await scraper.getProfile(username);
      const count = parseInt(options.count, 10) || 100;
      const followers = [];
      for await (const f of scraper.getFollowers(profile.id, count)) {
        followers.push(f);
      }
      spinner.stop();

      console.log(chalk.bold.cyan(`\n  @${username} — ${followers.length} followers:\n`));
      for (const f of followers) {
        console.log(`  ${chalk.bold(f.name)} ${chalk.gray(`@${f.username}`)} — ${formatNumber(f.followersCount)} followers`);
      }
      console.log('');
    } catch (error) {
      spinner.fail(chalk.red(`Failed: ${error.message}`));
      process.exitCode = 1;
    }
  });

clientCmd
  .command('trends')
  .description('Show trending topics (HTTP client)')
  .action(async () => {
    const spinner = ora('Fetching trends...').start();
    try {
      const { Scraper } = await import('../client/index.js');
      const scraper = new Scraper();
      const cookiePath = path.join(CONFIG_DIR, 'cookies.json');
      await loadOptionalCookies(scraper, cookiePath);

      const trends = await scraper.getTrends();
      spinner.stop();

      if (trends.length === 0) {
        console.log(chalk.yellow('\n  No trends available.\n'));
        return;
      }

      console.log(chalk.bold.cyan('\n  Trending Topics:\n'));
      for (let i = 0; i < Math.min(trends.length, 20); i++) {
        const t = trends[i];
        console.log(`  ${chalk.bold(String(i + 1).padStart(2))}. ${chalk.white(t.name)} ${t.tweetCount ? chalk.gray(`(${t.tweetCount})`) : ''}`);
      }
      console.log('');
    } catch (error) {
      spinner.fail(chalk.red(`Failed: ${error.message}`));
      process.exitCode = 1;
    }
  });

clientCmd
  .command('whoami')
  .description('Show authenticated user profile (HTTP client)')
  .action(async () => {
    const spinner = ora('Checking identity...').start();
    try {
      const { Scraper } = await import('../client/index.js');
      const scraper = new Scraper();
      const cookiePath = path.join(CONFIG_DIR, 'cookies.json');
      await scraper.loadCookies(cookiePath);

      const profile = await scraper.me();
      spinner.stop();

      console.log(chalk.bold.cyan(`\n  ${profile.name}`), chalk.gray(`@${profile.username}`));
      console.log(`  ${chalk.bold(formatNumber(profile.followersCount))} followers  ·  ${chalk.bold(formatNumber(profile.followingCount))} following`);
      console.log('');
    } catch (error) {
      spinner.fail(chalk.red(`Failed: ${error.message}`));
      process.exitCode = 1;
    }
  });

// ============================================================================
// Parse and Run
// ============================================================================

// Fifty-plus commands printed as one flat alphabetical list tells a newcomer
// nothing about where to start. Replace Commander's root help with the grouped
// screen; sub-command help keeps the default format, which is fine at that size.
const defaultFormatHelp = Help.prototype.formatHelp;
program.configureHelp({
  formatHelp(command, helper) {
    return command === program
      ? renderRootHelp(program, VERSION)
      : defaultFormatHelp.call(this, command, helper);
  },
});

// Commander prints help and exits when it is given no arguments, so bare
// `xactions` lands on the grouped screen above. That screen points at
// `xactions quickstart` in three places, which is where a first-time user
// should go; there is deliberately no redirect here, because an implicit jump
// would hide the command list from someone who ran the binary to see it.

/**
 * Is this module the process entry point?
 *
 * The `xactions` bin is a symlink npm creates in node_modules/.bin, so
 * `process.argv[1]` is the link while `import.meta.url` is the real file.
 * Resolving argv[1] through realpath makes `node src/cli/index.js`,
 * `npx xactions` and a global install all compare equal.
 *
 * @returns {boolean}
 */
function isEntryPoint() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

// Importing `xactions/cli` must not run the CLI: parse() would read the host
// process's argv and could exit it. Only parse when run as the binary. A
// failed run ends with a pointer to `xactions doctor --report`, and an error
// no command caught prints its message rather than an unhandled rejection.
if (isEntryPoint()) {
  installFailureHint(program);
  program.parseAsync().catch((error) => reportFatal(error));
}

export { program, isEntryPoint, createMediaScrapers, createHttpScraper, loadSavedCookieString };
