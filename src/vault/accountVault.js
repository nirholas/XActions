// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * Account Vault — a per-platform credential store agents can manage.
 *
 * `~/.xactions/accounts.db` (resolved through `resolveCacheDir()`, so
 * `$XACTIONS_HOME` is honoured) already holds the Twitter-only `accounts`
 * pool table managed by `accountPool.js`. This module adds a second,
 * independent table in the same file — `vault_accounts` — keyed by
 * `(platform, name)` and holding a credentials JSON blob plus an optional
 * proxy. It never touches the pool's `accounts`/`rate_limits` tables, so
 * the two stores can evolve separately.
 *
 * Platforms: `twitter` (aliases `x`), `bluesky` (`bsky`), `mastodon`
 * (`masto`). `threads` is rejected up front — its scraper is anonymous by
 * design, so there are no credentials to store.
 *
 * Encryption at rest: when `XACTIONS_VAULT_KEY` (or, failing that,
 * `XACTIONS_ORG_KEY`, so one passphrase can cover org sessions too) is set,
 * each row's credentials are sealed with AES-256-GCM under a scrypt key with
 * a per-row salt, using the same `sealSession`/`openSession` as
 * `src/orgs/sessions.js`. Without a key the row is plain JSON protected only
 * by the owner-only file mode, and `add`/`list` report `encrypted: false`.
 * A sealed row refuses to open without the key rather than falling back.
 *
 * Masking contract: `list`/`get`/`add`/`remove`/`use` results carry platform,
 * name, proxy *host*, whether the row is encrypted, and timestamps only. Raw credentials never appear in a
 * return value; `test` returns `{ ok, reason }` where `reason` is a status
 * line, never a token.
 *
 * `use` is the only bridge back to a live session, and only for twitter:
 * it backs up the current `cookies.json` to a timestamped
 * `cookies.json.bak-<time>` (so repeated switches never overwrite the
 * session you started with) and writes
 * the stored jar (mode 0600) into both session directories — `~/.xactions/`
 * (the hardcoded path the CLI reads, `src/cli/index.js` CONFIG_DIR) and
 * `resolveCacheDir()` when that differs (the `$XACTIONS_HOME` readers in
 * `src/utils/savedSession.js`) — plus the auth_token/ct0 mirror into
 * config.json that `xactions login` performs. Bluesky/Mastodon rows are
 * stored credentials waiting for the multiplatform-wiring work; activating
 * them is a later goal.
 *
 * @author nich (@nichxbt)
 * @license Apache-2.0
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { resolveCacheDir } from '../scrapers/twitter/http/queryIds.js';
import { parseCookieInput } from '../client/auth/cookieImport.js';
import { openSession, sealSession } from '../orgs/sessions.js';

/**
 * The slice of better-sqlite3 the vault uses (the package ships no types).
 * @typedef {object} VaultStatement
 * @property {(...params: unknown[]) => unknown} get
 * @property {(...params: unknown[]) => unknown[]} all
 * @property {(...params: unknown[]) => unknown} run
 *
 * @typedef {object} VaultDb
 * @property {(sql: string) => VaultStatement} prepare
 * @property {(sql: string) => void} exec
 * @property {(source: string) => unknown} pragma
 * @property {() => void} close
 */

/**
 * One `vault_accounts` row as SQLite returns it.
 * @typedef {object} VaultRow
 * @property {string} platform
 * @property {string} name
 * @property {string} credentials - plain JSON, or a sealed envelope as JSON
 * @property {string|null} proxy
 * @property {number} locked
 * @property {number} added_at
 * @property {number|null} last_used
 */

/**
 * A cookie as `cookies.json` stores it; extra fields (domain, path, ...) ride along.
 * @typedef {{name: string, value: string} & Record<string, unknown>} Cookie
 */

/**
 * Platform-shaped credential fields: `{ cookies }` for twitter,
 * `{ identifier, password, service? }` for bluesky,
 * `{ instance, accessToken }` for mastodon.
 * @typedef {Record<string, any>} Credentials
 */

/**
 * Which account a call means. `platform` may be omitted when the name is
 * unique across platforms.
 * @typedef {{platform?: string, name?: string}} AccountRef
 */

const SqliteDatabase = /** @type {new (filename: string) => VaultDb} */ (/** @type {unknown} */ (Database));

const DB_FILENAME = 'accounts.db';
// Login (com.atproto.server.createSession) is served by a PDS through the
// bsky.social entryway. public.api.bsky.app is the read-only AppView and
// answers createSession with HTTP 405.
const DEFAULT_BSKY_SERVICE = 'https://bsky.social';

/** Passphrase variables, in the order they are tried. */
export const VAULT_KEY_ENVS = Object.freeze(['XACTIONS_VAULT_KEY', 'XACTIONS_ORG_KEY']);
const SEALED_FORMAT = 'aes-256-gcm/scrypt';
const TEST_TIMEOUT_MS = 20_000;

/** Platforms the vault stores credentials for, in display order. */
export const SUPPORTED_PLATFORMS = Object.freeze(['twitter', 'bluesky', 'mastodon']);

const PLATFORM_ALIASES = Object.freeze({
  twitter: 'twitter',
  x: 'twitter',
  bluesky: 'bluesky',
  bsky: 'bluesky',
  mastodon: 'mastodon',
  masto: 'mastodon',
});

/** Error type for every vault rejection, so callers can catch one class. */
export class AccountVaultError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AccountVaultError';
  }
}

// ---------------------------------------------------------------------------
// Platform + credential normalisation
// ---------------------------------------------------------------------------

/**
 * Canonical platform name, or a thrown error naming what is supported.
 * Threads gets its own message because it is a real scraper platform — it
 * is rejected here for a different reason (no credentials exist to store).
 *
 * @param {string} input
 * @returns {'twitter'|'bluesky'|'mastodon'}
 */
export function normalizePlatform(input) {
  const raw = String(input || '').trim().toLowerCase();
  if (raw === 'threads') {
    throw new AccountVaultError(
      'Threads has no stored credentials — its scraper is anonymous by design. ' +
        `Supported platforms: ${SUPPORTED_PLATFORMS.join(', ')}.`,
    );
  }
  const platform = PLATFORM_ALIASES[raw];
  if (!platform) {
    throw new AccountVaultError(
      `Unknown platform "${input}". Supported platforms: ${SUPPORTED_PLATFORMS.join(', ')}.`,
    );
  }
  return platform;
}

/**
 * Turn any cookie shape `login --cookies-file` accepts into the parsed
 * array form `cookies.json` stores: a header/cookies.txt/storageState
 * string through `parseCookieInput`, an array of `{name, value}` objects,
 * or a `{ auth_token, ct0, ... }` map.
 *
 * @param {unknown} input
 * @returns {Cookie[]}
 */
function cookieArray(input) {
  if (typeof input === 'string') {
    try {
      return parseCookieInput(input);
    } catch (error) {
      // A JSON.parse failure quotes the start of the text, which may be a
      // file the caller pointed at. Keep only the parser's own messages.
      if (error instanceof SyntaxError) {
        throw new AccountVaultError(
          'Twitter cookies look like JSON but do not parse. Export them again as cookies.txt, ' +
            'Cookie-Editor JSON, Playwright storageState, or "auth_token=...; ct0=...".',
        );
      }
      throw new AccountVaultError(error.message);
    }
  }

  /** @type {Cookie[]} */
  let cookies;
  if (Array.isArray(input)) {
    cookies = input
      .filter((c) => c && c.name && c.value != null)
      .map((c) => ({ ...c, name: String(c.name), value: String(c.value) }));
  } else if (input && typeof input === 'object') {
    cookies = Object.entries(input)
      .filter(([, v]) => v != null && v !== '')
      .map(([name, value]) => ({ name, value: String(value) }));
  } else {
    throw new AccountVaultError(
      'Twitter credentials must be a cookie string (cookies.txt, Cookie-Editor JSON, ' +
        'Playwright storageState, or "auth_token=...; ct0=..."), a cookie array, or a { auth_token, ct0 } map.',
    );
  }

  if (cookies.length === 0) {
    throw new AccountVaultError('Twitter credentials contained no usable cookies.');
  }
  // Names are bare tokens and values must not carry ';' or control chars —
  // either would inject extra pairs when the jar is rebuilt as a Cookie
  // header (parseCookieInput already enforces this for string input).
  for (const cookie of cookies) {
    if (/[;=\s]/.test(cookie.name)) {
      // The name is not quoted back: it may come from a file the caller
      // pointed at, and the error reaches the agent.
      throw new AccountVaultError('A cookie name contains separator or whitespace characters and was rejected.');
    }
    // eslint-disable-next-line no-control-regex
    if (/[;\u0000-\u001f\u007f]/.test(cookie.value)) {
      throw new AccountVaultError(
        'A cookie value contains \';\' or control characters and was rejected.',
      );
    }
  }
  return cookies;
}

/**
 * Validate and shape the credentials blob for one platform. Returns the
 * object stored as JSON in `vault_accounts.credentials`.
 *
 * @param {string} platform - a normalized platform name
 * @param {Credentials} credentials
 * @returns {Credentials}
 */
function normalizeCredentials(platform, credentials = {}) {
  if (platform === 'twitter') {
    // Accept `{ cookies: <payload> }` or the payload itself.
    const payload = credentials && typeof credentials === 'object' && 'cookies' in credentials
      ? credentials.cookies
      : credentials;
    const cookies = cookieArray(payload);
    if (!cookies.some((c) => c.name === 'auth_token' && c.value)) {
      throw new AccountVaultError(
        'Twitter credentials are missing auth_token — export a logged-in x.com session ' +
          '(cookies.txt, Cookie-Editor JSON, Playwright storageState, or "auth_token=...; ct0=...").',
      );
    }
    return { cookies };
  }

  if (platform === 'bluesky') {
    const identifier = String(credentials.identifier || '').trim();
    const password = String(credentials.password || '');
    const missing = [
      ...(!identifier ? ['identifier'] : []),
      ...(!password ? ['password (app password, not account password)'] : []),
    ];
    if (missing.length > 0) {
      throw new AccountVaultError(`Bluesky credentials are missing: ${missing.join(', ')}.`);
    }
    /** @type {Credentials} */
    const out = { identifier, password };
    if (credentials.service) {
      out.service = normalizeHttpsUrl(credentials.service, 'Bluesky service');
    }
    return out;
  }

  // mastodon
  const rawInstance = String(credentials.instance || '').trim();
  const accessToken = String(credentials.accessToken || '').trim();
  const missing = [
    ...(!rawInstance ? ['instance'] : []),
    ...(!accessToken ? ['accessToken'] : []),
  ];
  if (missing.length > 0) {
    throw new AccountVaultError(`Mastodon credentials are missing: ${missing.join(', ')}.`);
  }
  return {
    instance: normalizeHttpsUrl(rawInstance, 'Mastodon instance'),
    accessToken,
  };
}

/**
 * Host (with port) of a proxy URL, credentials stripped — the only part of
 * the proxy `list` is allowed to show.
 *
 * @param {string|null} proxy
 * @returns {string|null}
 */
function proxyHost(proxy) {
  if (!proxy) return null;
  try {
    return new URL(proxy).host;
  } catch {
    try {
      return new URL(`http://${proxy}`).host;
    } catch {
      return null;
    }
  }
}

/**
 * Normalize a credential endpoint URL (bluesky service, mastodon instance)
 * to a canonical https URL. WHATWG parsing catches the bypasses a regex
 * misses — `http:host`, `http:\\host`, `HTTP:HOST`, `http:/host`,
 * `ftp://host` all parse but never reach `https:`.
 *
 * An explicit scheme must be `https://`; a bare host gets `https://`
 * prefixed. Anything else (including any `:`-carrying non-https input)
 * is rejected.
 *
 * @param {unknown} value
 * @param {string} label - e.g. 'Bluesky service'
 * @returns {string}
 */
function normalizeHttpsUrl(value, label) {
  const raw = String(value || '').trim();
  if (!raw) throw new AccountVaultError(`${label} URL is required.`);
  // Prefix unless an explicit 'scheme://' is present — 'host:8080' has a
  // colon but no scheme, and WHATWG would read 'host:' as the protocol.
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new AccountVaultError(`${label} "${raw}" is not a valid URL.`);
  }
  if (parsed.protocol !== 'https:') {
    throw new AccountVaultError(
      `${label} must be an https:// URL — plaintext or non-https targets would send credentials unencrypted.`,
    );
  }
  // Reject authority-confusion inputs like 'http:\\host' or 'http:/host':
  // with no '://' they were prefixed to 'https://http:\\host', which WHATWG
  // silently parses as host 'http' — the original scheme text survives only
  // in the path. A bare hostname never contains ':' or '\\', so reject any
  // raw input whose pre-prefix text looks like 'word:' or 'word;'.
  if (/^[a-z][a-z0-9+.-]*[:;\\/]/i.test(raw) && !/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    throw new AccountVaultError(
      `${label} "${raw}" is not a valid https URL — write it as https://host[:port][/path].`,
    );
  }
  return parsed.toString().replace(/\/+$/, '');
}

/**
 * Validate the optional per-account proxy. Accepts a full URL
 * (`http://user:pass@host:port`, `socks5://...`) or a bare `host:port`.
 *
 * @param {unknown} proxy
 * @returns {string|null}
 */
function normalizeProxy(proxy) {
  if (proxy == null || String(proxy).trim() === '') return null;
  const value = String(proxy).trim();
  // Canonicalize: a bare host:port gets an http:// prefix so downstream
  // consumers (undici ProxyAgent) always receive a parseable URL. Schemes
  // are restricted to what the HTTP client actually supports.
  // A scheme only counts when written as 'scheme://'; 'host:port' is a
  // bare authority, not a scheme (WHATWG would parse 'localhost:8080' as
  // protocol 'localhost:').
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(value);
  const candidate = hasScheme ? value : `http://${value}`;
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new AccountVaultError(
      `Proxy "${value}" is not a valid URL — use http(s)://[user:pass@]host:port or socks5://host:port.`,
    );
  }
  if (!['http:', 'https:', 'socks5:', 'socks5h:'].includes(parsed.protocol)) {
    throw new AccountVaultError(
      `Proxy "${value}" uses unsupported scheme "${parsed.protocol}" — allowed: http, https, socks5, socks5h.`,
    );
  }
  return parsed.toString();
}

/**
 * The directory the CLI reads the live X session from. `src/cli/index.js`
 * hardcodes `os.homedir()/.xactions` (CONFIG_DIR/COOKIE_FILE), so `use`
 * must write there regardless of `$XACTIONS_HOME` — the vault DB honours
 * `resolveCacheDir()`, the session jar does not.
 *
 * @returns {string}
 */
function sessionDir() {
  return path.join(os.homedir(), '.xactions');
}

/**
 * Read and validate a session `config.json`. Missing file → `{}`. Anything
 * that is not a JSON object (scalar, array, corrupt) is a clean
 * AccountVaultError — never a TypeError on property write.
 *
 * @param {string} configPath
 * @returns {Record<string, unknown>}
 */
function readSessionConfig(configPath) {
  let raw = null;
  try {
    raw = fs.readFileSync(configPath, 'utf8');
  } catch {
    // Missing config starts empty.
  }
  if (raw == null) return {};
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new AccountVaultError(
      `Existing ${configPath} is not valid JSON — fix or remove it before activating an account ` +
        '(refusing to overwrite it with a two-key stub).',
    );
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new AccountVaultError(
      `Existing ${configPath} is not a JSON object — fix or remove it before activating an account.`,
    );
  }
  return parsed;
}

/**
 * Mirror auth_token/ct0 into config.json, the fallback session path
 * `loadSavedSession` reads when the jar is missing. Mirrors
 * `saveImportedSession` in src/cli/index.js: other config keys are
 * preserved, modes stay owner-only. `use` validates every config.json with
 * `readSessionConfig` before it writes anything, so a corrupt one aborts
 * the activation instead of leaving a half-applied session.
 *
 * @param {string} dir
 * @param {Cookie[]} cookies
 */
function mirrorSessionTokens(dir, cookies) {
  const authToken = cookies.find((c) => c.name === 'auth_token')?.value;
  const csrfToken = cookies.find((c) => c.name === 'ct0')?.value;

  const configPath = path.join(dir, 'config.json');
  const config = readSessionConfig(configPath);
  if (authToken) config.authToken = authToken;
  if (csrfToken) config.csrfToken = csrfToken;
  else delete config.csrfToken;
  fs.writeFileSync(configPath, JSON.stringify(config, null, 2), { mode: 0o600 });
  fs.chmodSync(configPath, 0o600);
}

/**
 * Back up the jar `use` is about to replace, under a name no later switch
 * reuses. Skipped when the live jar already is the one being written, so
 * re-activating the current account does not pile up copies.
 *
 * @param {string} cookiePath
 * @param {string} nextJar - the serialized jar about to be written
 * @returns {string|null} the backup path, or null when none was needed
 */
function backupLiveJar(cookiePath, nextJar) {
  let current;
  try {
    current = fs.readFileSync(cookiePath, 'utf8');
  } catch {
    return null;
  }
  if (current === nextJar) return null;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let backupPath = `${cookiePath}.bak-${stamp}`;
  for (let n = 2; fs.existsSync(backupPath); n += 1) backupPath = `${cookiePath}.bak-${stamp}-${n}`;
  fs.writeFileSync(backupPath, current, { mode: 0o600 });
  fs.chmodSync(backupPath, 0o600);
  return backupPath;
}

/**
 * A `test()` failure reason goes straight back to the calling agent. Cap it
 * and strip URLs so a remote error page (or an HTML dump) cannot smuggle
 * hosts or markup into agent-visible output.
 *
 * @param {string} reason
 * @returns {string}
 */
function sanitizeReason(reason) {
  const text = String(reason || '').replace(/https?:\/\/\S+/gi, '<url>');
  return text.length > 200 ? `${text.slice(0, 197)}...` : text;
}

// ---------------------------------------------------------------------------
// Live credential checks (network — injectable for tests)
// ---------------------------------------------------------------------------

/**
 * Twitter: one authenticated GraphQL call. NotificationsTimeline requires a
 * logged-in session, so a dead cookie jar fails here even though public
 * profile reads would still answer as a guest. UserByRestId is deliberately
 * not used — it is 403-blocked upstream regardless of session health.
 *
 * @param {string} cookieHeader
 * @param {string|null} proxy
 * @returns {Promise<{ok: boolean, reason: string}>}
 */
async function defaultTwitterTest(cookieHeader, proxy) {
  const { createHttpScraper } = await import('../scrapers/twitter/http/index.js');
  const scraper = await createHttpScraper({
    cookies: cookieHeader,
    proxy: proxy || undefined,
  });
  await scraper.scrapeNotifications({ limit: 1 });
  return { ok: true, reason: 'session accepted by X' };
}

/**
 * Bluesky: the real login call. `createAgent` cannot be used for this — it
 * swallows login failures into a fetch fallback client that never
 * authenticates, so a bad password would look like a pass.
 *
 * When `proxy` is set, the request goes through undici's ProxyAgent via
 * `fetchWithDispatcher` — the same mechanism the HTTP client uses — so a
 * stored per-account proxy is honoured for this check too.
 *
 * @param {Credentials} creds `{ identifier, password, service? }`
 * @param {typeof fetch} fetchImpl
 * @param {string|null} proxy
 * @returns {Promise<{ok: boolean, reason: string}>}
 */
async function blueskyTest(creds, fetchImpl, proxy) {
  const service = String(creds.service || DEFAULT_BSKY_SERVICE).replace(/\/+$/, '');
  const init = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: creds.identifier, password: creds.password }),
    signal: AbortSignal.timeout(TEST_TIMEOUT_MS),
  };
  let res;
  try {
    if (proxy) {
      const { fetchWithDispatcher } = await import('../utils/http2.js');
      const undici = await import('undici').catch(() => null);
      if (!undici) {
        return { ok: false, reason: 'proxy configured but undici is not installed' };
      }
      init.dispatcher = new undici.ProxyAgent(proxy);
      res = await fetchWithDispatcher(fetchImpl, `${service}/xrpc/com.atproto.server.createSession`, init);
    } else {
      res = await fetchImpl(`${service}/xrpc/com.atproto.server.createSession`, init);
    }
  } finally {
    // One-shot check: release the proxy agent's sockets immediately.
    await init.dispatcher?.close().catch(() => {});
  }
  if (res.ok) return { ok: true, reason: 'login succeeded' };
  let detail = `HTTP ${res.status}`;
  try {
    const body = await res.json();
    const message = body?.message || body?.error;
    if (message) detail += `: ${message}`;
  } catch {
    // Status alone is still a usable reason.
  }
  return { ok: false, reason: detail };
}

/**
 * Mastodon: `verify_credentials` is the endpoint built for exactly this.
 * Honours the stored proxy the same way blueskyTest does.
 *
 * @param {Credentials} creds `{ instance, accessToken }`
 * @param {typeof fetch} fetchImpl
 * @param {string|null} proxy
 * @returns {Promise<{ok: boolean, reason: string}>}
 */
async function mastodonTest(creds, fetchImpl, proxy) {
  const init = {
    headers: { Authorization: `Bearer ${creds.accessToken}` },
    signal: AbortSignal.timeout(TEST_TIMEOUT_MS),
  };
  let res;
  try {
    if (proxy) {
      const { fetchWithDispatcher } = await import('../utils/http2.js');
      const undici = await import('undici').catch(() => null);
      if (!undici) {
        return { ok: false, reason: 'proxy configured but undici is not installed' };
      }
      init.dispatcher = new undici.ProxyAgent(proxy);
      res = await fetchWithDispatcher(fetchImpl, `${creds.instance}/api/v1/accounts/verify_credentials`, init);
    } else {
      res = await fetchImpl(`${creds.instance}/api/v1/accounts/verify_credentials`, init);
    }
  } finally {
    // One-shot check: release the proxy agent's sockets immediately.
    await init.dispatcher?.close().catch(() => {});
  }
  if (res.ok) return { ok: true, reason: 'token accepted' };
  return { ok: false, reason: `HTTP ${res.status}` };
}

// ---------------------------------------------------------------------------
// Vault
// ---------------------------------------------------------------------------

/**
 * @param {string} dbPath
 * @returns {VaultDb}
 */
function openVaultDb(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
  const db = new SqliteDatabase(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  db.exec(`
    CREATE TABLE IF NOT EXISTS vault_accounts (
      platform    TEXT NOT NULL,
      name        TEXT NOT NULL,
      credentials TEXT NOT NULL,
      proxy       TEXT,
      locked      INTEGER NOT NULL DEFAULT 0,
      added_at    INTEGER NOT NULL,
      last_used   INTEGER,
      PRIMARY KEY (platform, name)
    );
  `);
  // Credentials sit in the WAL until a checkpoint, so the sidecar files get
  // the same owner-only mode as the main database file.
  for (const sidecar of ['', '-wal', '-shm', '-journal']) {
    try {
      fs.chmodSync(`${dbPath}${sidecar}`, 0o600);
    } catch {
      // Best effort: the sidecar may not exist yet or the filesystem may not
      // support POSIX modes.
    }
  }
  return db;
}

/**
 * Re-assert owner-only mode on the database sidecars. WAL writes happen on
 * every mutation, and better-sqlite3 can recreate the sidecars, so each
 * write path calls this after its statements.
 * @param {string} dbPath
 */
function tightenDbSidecarModes(dbPath) {
  for (const sidecar of ['', '-wal', '-shm', '-journal']) {
    try {
      fs.chmodSync(`${dbPath}${sidecar}`, 0o600);
    } catch {
      // Sidecar absent or non-POSIX filesystem — nothing to tighten.
    }
  }
}

/**
 * Create (or reopen) the vault.
 *
 * @param {object} [options]
 * @param {string} [options.dbPath] - SQLite file. Defaults to
 *   `accounts.db` inside `resolveCacheDir()` (`$XACTIONS_HOME` or
 *   `~/.xactions`) — the same file the Twitter account pool uses, but a
 *   different table.
 * @param {typeof fetch} [options.fetchImpl] - fetch for the bluesky/mastodon
 *   credential checks; injectable for tests.
 * @param {(cookieHeader: string, proxy: string|null) => Promise<{ok: boolean, reason: string}>} [options.twitterTest]
 *   The twitter credential check; injectable for tests.
 * @param {NodeJS.ProcessEnv} [options.env] - where the passphrase is read
 *   from (`XACTIONS_VAULT_KEY`, then `XACTIONS_ORG_KEY`). Defaults to
 *   `process.env`.
 */
export function createAccountVault(options = {}) {
  const dbPath = options.dbPath || path.join(resolveCacheDir(), DB_FILENAME);
  if (dbPath.startsWith('memory:') || dbPath.startsWith(':memory:')) {
    throw new AccountVaultError('The account vault needs a filesystem-backed XActions home.');
  }
  const fetchImpl = options.fetchImpl || fetch;
  const twitterTest = options.twitterTest || defaultTwitterTest;
  const env = options.env || process.env;
  const keyEnv = VAULT_KEY_ENVS.find((name) => env[name]);
  const passphrase = keyEnv ? env[keyEnv] : null;

  const db = openVaultDb(dbPath);

  const stmts = {
    upsert: db.prepare(`
      INSERT INTO vault_accounts (platform, name, credentials, proxy, added_at)
      VALUES (@platform, @name, @credentials, @proxy, @added_at)
      ON CONFLICT(platform, name) DO UPDATE SET
        credentials = excluded.credentials,
        proxy = excluded.proxy
    `),
    get: db.prepare('SELECT * FROM vault_accounts WHERE platform = ? AND name = ?'),
    byName: db.prepare('SELECT * FROM vault_accounts WHERE name = ? ORDER BY platform ASC'),
    listAll: db.prepare('SELECT * FROM vault_accounts ORDER BY platform ASC, name ASC'),
    listByPlatform: db.prepare('SELECT * FROM vault_accounts WHERE platform = ? ORDER BY name ASC'),
    remove: db.prepare('DELETE FROM vault_accounts WHERE platform = ? AND name = ?'),
    touch: db.prepare('UPDATE vault_accounts SET last_used = ? WHERE platform = ? AND name = ?'),
  };

  /**
   * Account names are printed in CLI tables and matched by exact string, so
   * control characters (notably newlines) would break the layout and let one
   * name impersonate another. Trim and reject them at the boundary.
   *
   * @param {unknown} name
   * @returns {string}
   */
  function normalizeName(name) {
    const value = String(name || '').trim();
    if (!value) throw new AccountVaultError('Account name is required.');
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(value)) {
      throw new AccountVaultError('Account name must not contain control characters.');
    }
    return value;
  }

  /**
   * Parse stored credentials JSON. A corrupt row gets a clean error instead
   * of a raw SyntaxError with the whole blob.
   *
   * @param {VaultRow} row
   * @returns {Credentials}
   */
  function parseStoredCredentials(row) {
    let stored;
    try {
      stored = JSON.parse(row.credentials);
    } catch {
      throw new AccountVaultError(
        `Stored credentials for ${row.platform}/"${row.name}" are corrupt — remove and re-add the account.`,
      );
    }
    if (stored?.encryption !== SEALED_FORMAT) return stored;
    if (!passphrase) {
      throw new AccountVaultError(
        `The credentials for ${row.platform}/"${row.name}" are encrypted. ` +
          `Set ${VAULT_KEY_ENVS.join(' or ')} to the passphrase they were saved with.`,
      );
    }
    try {
      return /** @type {Credentials} */ (openSession(stored, passphrase));
    } catch {
      throw new AccountVaultError(
        `Could not decrypt ${row.platform}/"${row.name}": ${keyEnv} is not the passphrase it was saved with.`,
      );
    }
  }

  /**
   * The text stored in `vault_accounts.credentials`: a sealed envelope when
   * a passphrase is set, plain JSON otherwise.
   *
   * @param {Credentials} credentials
   * @returns {string}
   */
  function serializeCredentials(credentials) {
    // sealSession/openSession JSON-encode whatever they are given; their
    // JSDoc names a cookie jar because that is what orgs stores.
    return JSON.stringify(passphrase ? sealSession(/** @type {any} */ (credentials), passphrase) : credentials);
  }

  /** @param {VaultRow} row */
  function isEncryptedRow(row) {
    try {
      return JSON.parse(row.credentials)?.encryption === SEALED_FORMAT;
    } catch {
      return false;
    }
  }

  /**
   * Masked public shape of a row — the only shape that leaves the vault.
   * @param {VaultRow} row
   */
  function maskRow(row) {
    return {
      platform: row.platform,
      name: row.name,
      proxy: proxyHost(row.proxy),
      encrypted: isEncryptedRow(row),
      addedAt: new Date(row.added_at).toISOString(),
      lastUsedAt: row.last_used ? new Date(row.last_used).toISOString() : null,
      // `locked` stays in the schema for pool compatibility but is never
      // exposed: the vault does not lock accounts.
    };
  }

  /**
   * Find a row without throwing on a miss. Throws only when `name` alone
   * matches rows on several platforms.
   * @param {AccountRef} [ref]
   * @returns {VaultRow|null}
   */
  function findEntry({ platform, name } = {}) {
    const accountName = normalizeName(name);

    if (platform) {
      return /** @type {VaultRow|undefined} */ (stmts.get.get(normalizePlatform(platform), accountName)) || null;
    }
    const rows = /** @type {VaultRow[]} */ (stmts.byName.all(accountName));
    if (rows.length > 1) {
      throw new AccountVaultError(
        `"${accountName}" exists on multiple platforms (${rows.map((r) => r.platform).join(', ')}) — pass platform to disambiguate.`,
      );
    }
    return rows[0] || null;
  }

  /**
   * findEntry that turns a miss into a clear error.
   * @param {AccountRef} [ref]
   * @returns {VaultRow}
   */
  function resolveEntry({ platform, name } = {}) {
    const row = findEntry({ platform, name });
    if (!row) {
      const where = platform ? ` on ${normalizePlatform(platform)}` : '';
      throw new AccountVaultError(`No account named "${String(name || '').trim()}"${where} in the vault.`);
    }
    return row;
  }

  return {
    /**
     * Store an account. An existing `(platform, name)` is only overwritten
     * when `replace` is true; the replacement keeps the original `added_at`.
     *
     * @param {object} [input]
     * @param {string} [input.platform] - twitter|x, bluesky|bsky, mastodon|masto
     * @param {string} [input.name]
     * @param {Credentials} [input.credentials] - platform-shaped credential fields
     * @param {string} [input.proxy]
     * @param {boolean} [input.replace] - overwrite an existing account
     * @returns {Promise<{platform: string, name: string, proxy: string|null, replaced: boolean, encrypted: boolean}>}
     */
    async add({ platform: rawPlatform, name, credentials, proxy, replace = false } = {}) {
      const platform = normalizePlatform(rawPlatform);
      const accountName = normalizeName(name);

      const normalized = normalizeCredentials(platform, credentials);
      const proxyValue = normalizeProxy(proxy);
      const replaced = Boolean(stmts.get.get(platform, accountName));
      if (replaced && replace !== true) {
        throw new AccountVaultError(
          `A ${platform} account named "${accountName}" already exists. ` +
            'Pass replace (CLI: --replace) to overwrite its credentials, or choose another name.',
        );
      }

      stmts.upsert.run({
        platform,
        name: accountName,
        credentials: serializeCredentials(normalized),
        proxy: proxyValue,
        added_at: Date.now(),
      });
      tightenDbSidecarModes(dbPath);

      return { platform, name: accountName, proxy: proxyHost(proxyValue), replaced, encrypted: Boolean(passphrase) };
    },

    /**
     * One masked entry, or null when nothing matches. Throws on an
     * ambiguous name (same name on several platforms, no platform given).
     * @param {AccountRef} [ref]
     */
    async get({ platform, name } = {}) {
      const row = findEntry({ platform, name });
      return row ? maskRow(row) : null;
    },

    /**
     * Masked entries, optionally filtered to one platform.
     * @param {{platform?: string}} [filter]
     */
    async list({ platform } = {}) {
      const rows = /** @type {VaultRow[]} */ (platform
        ? stmts.listByPlatform.all(normalizePlatform(platform))
        : stmts.listAll.all());
      return rows.map(maskRow);
    },

    /**
     * Delete an account. Throws when nothing matches.
     * @param {AccountRef} [ref]
     * @returns {Promise<{removed: true, platform: string, name: string}>}
     */
    async remove({ platform, name } = {}) {
      const row = resolveEntry({ platform, name });
      stmts.remove.run(row.platform, row.name);
      tightenDbSidecarModes(dbPath);
      return { removed: true, platform: row.platform, name: row.name };
    },

    /**
     * Activate a stored twitter account as the live X session. The jar is
     * written atomically (tmp+rename, mode 0600) to BOTH session dirs —
     * `~/.xactions/` (the CLI's hardcoded path) and `resolveCacheDir()`
     * when it differs — with each existing `cookies.json` backed up to a
     * timestamped `cookies.json.bak-<time>` (0600), skipped when it already
     * holds the jar being written. `config.json` token mirrors are written
     * FIRST, so a mirror failure aborts before any jar is touched. Other
     * platforms throw — they have no live-session concept yet.
     *
     * @param {AccountRef} [ref]
     * @returns {Promise<{activated: string, platform: 'twitter', cookies: number, backups: string[]}>}
     */
    async use({ platform, name } = {}) {
      const row = resolveEntry({ platform, name });
      if (row.platform !== 'twitter') {
        throw new AccountVaultError(
          `Only twitter accounts can be activated as the live X session — "${row.name}" is a ${row.platform} account (stored credentials only).`,
        );
      }
      const cookies = /** @type {Cookie[]} */ (parseStoredCredentials(row).cookies);
      // Two readers, two directories: the CLI hardcodes ~/.xactions
      // (src/cli/index.js CONFIG_DIR), while $XACTIONS_HOME readers
      // (src/utils/savedSession.js sessionDir) follow the vault's cache
      // dir. Write the session to both so `use` activates everywhere.
      // Dedup on realpath so a symlink-aliased dir cannot make the `.bak`
      // of the second pass capture the jar the first pass just wrote.
      /** @type {string[]} */
      const dirs = [];
      const seenDirs = new Set();
      const candidates = [sessionDir()];
      const cacheDir = resolveCacheDir();
      if (!cacheDir.startsWith('memory:')) candidates.push(cacheDir);
      for (const dir of candidates) {
        let key;
        try {
          key = fs.realpathSync(dir);
        } catch {
          key = path.resolve(dir);
        }
        if (!seenDirs.has(key)) {
          seenDirs.add(key);
          dirs.push(dir);
        }
      }

      // Create dirs, then validate EVERY config.json up front: a corrupt
      // mirror target aborts before any dir is touched.
      for (const dir of dirs) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      for (const dir of dirs) readSessionConfig(path.join(dir, 'config.json'));

      // Per-dir interleave — each dir is fully switched (jar + backup +
      // mirror) before the next starts, so a mid-loop failure leaves at
      // worst one dir switched, never a config/jar split inside a dir.
      // Jar first: config.json tokens are only a fallback mirror, so a
      // mirror write failure still leaves a working session via the jar.
      const jar = JSON.stringify(cookies, null, 2);
      /** @type {string[]} */
      const backups = [];
      for (const dir of dirs) {
        const cookiePath = path.join(dir, 'cookies.json');
        const backupPath = backupLiveJar(cookiePath, jar);
        if (backupPath) backups.push(backupPath);
        // tmp+rename: a crash mid-write must never leave a truncated jar.
        const tmpPath = `${cookiePath}.tmp-${process.pid}`;
        fs.writeFileSync(tmpPath, jar, { mode: 0o600 });
        fs.renameSync(tmpPath, cookiePath);
        fs.chmodSync(cookiePath, 0o600);
        mirrorSessionTokens(dir, cookies);
      }

      stmts.touch.run(Date.now(), row.platform, row.name);
      tightenDbSidecarModes(dbPath);
      return { activated: row.name, platform: 'twitter', cookies: cookies.length, backups };
    },

    /**
     * Light authenticated check per platform. Never returns credentials —
     * `{ ok, reason }` only, and a failed check does not lock or remove the
     * row (the vault never locks; that is the pool's job).
     *
     * @param {AccountRef} [ref]
     * @returns {Promise<{platform: string, name: string, ok: boolean, reason: string}>}
     */
    async test({ platform, name } = {}) {
      const row = resolveEntry({ platform, name });
      const creds = parseStoredCredentials(row);

      /** @type {{ok: boolean, reason: string}} */
      let result;
      try {
        if (row.platform === 'twitter') {
          const header = /** @type {Cookie[]} */ (creds.cookies || []).map((c) => `${c.name}=${c.value}`).join('; ');
          result = await twitterTest(header, row.proxy);
        } else if (row.platform === 'bluesky') {
          result = await blueskyTest(creds, fetchImpl, row.proxy);
        } else {
          result = await mastodonTest(creds, fetchImpl, row.proxy);
        }
      } catch (error) {
        result = { ok: false, reason: sanitizeReason(error.message) };
      }
      result.reason = sanitizeReason(result.reason);

      // last_used only records successful checks — a failed check is not a use.
      if (result.ok) {
        stmts.touch.run(Date.now(), row.platform, row.name);
        tightenDbSidecarModes(dbPath);
      }
      return { platform: row.platform, name: row.name, ...result };
    },

    /** Close the underlying SQLite handle. */
    close() {
      db.close();
    },
  };
}

export default { createAccountVault, AccountVaultError, SUPPORTED_PLATFORMS, normalizePlatform };
