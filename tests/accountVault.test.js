// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
// XActions account vault tests — offline: network checks are injected fakes,
// the CLI runs against a temp XACTIONS_HOME.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createAccountVault,
  AccountVaultError,
  normalizePlatform,
  SUPPORTED_PLATFORMS,
} from '../src/vault/accountVault.js';
import { toolMap } from '../src/mcp/local-tools.js';

const CLI = fileURLToPath(new URL('../src/cli/index.js', import.meta.url));
const TWITTER_COOKIES = 'auth_token=tok-abc; ct0=csrf-123';
const BSKY_CREDS = { identifier: 'alice.bsky.social', password: 'app-pass-xyz' };
const MASTO_CREDS = { instance: 'mastodon.social', accessToken: 'masto-tok' };

/** Fake fetch that answers per-host so bluesky/mastodon tests never touch net. */
function fakeFetch(handlers = {}) {
  return async (url) => {
    for (const [match, responder] of Object.entries(handlers)) {
      if (String(url).includes(match)) {
        const { status = 200, body = {} } = typeof responder === 'function' ? responder() : responder;
        return { ok: status >= 200 && status < 300, status, json: async () => body };
      }
    }
    return { ok: false, status: 599, json: async () => ({}) };
  };
}

function makeVault(home, overrides = {}) {
  return createAccountVault({
    dbPath: path.join(home, 'accounts.db'),
    cacheDir: home,
    fetchImpl: fakeFetch({
      'createSession': { status: 200, body: { accessJwt: 'jwt' } },
      'verify_credentials': { status: 200, body: { acct: 'alice' } },
    }),
    twitterTest: async () => ({ ok: true, reason: 'session accepted by X' }),
    ...overrides,
  });
}

describe('accountVault', () => {
  let home;
  let previousHome;
  let previousHomeDir;
  let previousKeys;

  beforeEach(async () => {
    home = await fsp.mkdtemp(path.join(os.tmpdir(), 'xactions-vault-'));
    previousHome = process.env.XACTIONS_HOME;
    previousHomeDir = process.env.HOME;
    previousKeys = { XACTIONS_VAULT_KEY: process.env.XACTIONS_VAULT_KEY, XACTIONS_ORG_KEY: process.env.XACTIONS_ORG_KEY };
    delete process.env.XACTIONS_VAULT_KEY;
    delete process.env.XACTIONS_ORG_KEY;
    process.env.XACTIONS_HOME = home;
    process.env.HOME = home;
  });

  afterEach(async () => {
    if (previousHome === undefined) delete process.env.XACTIONS_HOME;
    else process.env.XACTIONS_HOME = previousHome;
    if (previousHomeDir === undefined) delete process.env.HOME;
    else process.env.HOME = previousHomeDir;
    for (const [key, value] of Object.entries(previousKeys)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await fsp.rm(home, { recursive: true, force: true });
  });

  describe('normalizePlatform', () => {
    it('accepts canonical names and aliases', () => {
      expect(normalizePlatform('twitter')).toBe('twitter');
      expect(normalizePlatform('x')).toBe('twitter');
      expect(normalizePlatform('bluesky')).toBe('bluesky');
      expect(normalizePlatform('bsky')).toBe('bluesky');
      expect(normalizePlatform('mastodon')).toBe('mastodon');
      expect(normalizePlatform('masto')).toBe('mastodon');
    });

    it('rejects threads naming the supported platforms', () => {
      expect(() => normalizePlatform('threads')).toThrow(AccountVaultError);
      expect(() => normalizePlatform('threads')).toThrow(/twitter, bluesky, mastodon/);
      expect(() => normalizePlatform('threads')).toThrow(/anonymous/i);
    });

    it('rejects unknown platforms listing the valid ones', () => {
      expect(() => normalizePlatform('myspace')).toThrow(/Unknown platform/);
      expect(() => normalizePlatform('myspace')).toThrow(/twitter, bluesky, mastodon/);
    });
  });

  describe('add', () => {
    it('stores twitter cookies from a header string and masks the result', async () => {
      const vault = makeVault(home);
      const result = await vault.add({
        platform: 'twitter', name: 'a1',
        credentials: { cookies: TWITTER_COOKIES },
        proxy: 'http://user:pass@proxy.example.com:8080',
      });
      expect(result).toMatchObject({ platform: 'twitter', name: 'a1', proxy: 'proxy.example.com:8080', replaced: false });
      expect(JSON.stringify(result)).not.toContain('tok-abc');
      expect(JSON.stringify(result)).not.toContain('pass@');
      vault.close();
    });

    it('rejects twitter credentials without auth_token and writes nothing', async () => {
      const vault = makeVault(home);
      await expect(
        vault.add({ platform: 'twitter', name: 'bad', credentials: { cookies: 'ct0=only' } })
      ).rejects.toThrow(/auth_token/);
      expect(await vault.list()).toHaveLength(0);
      vault.close();
    });

    it('rejects bluesky missing fields, naming them', async () => {
      const vault = makeVault(home);
      await expect(
        vault.add({ platform: 'bluesky', name: 'b1', credentials: { identifier: 'a.bsky.social' } })
      ).rejects.toThrow(/password/);
      await expect(
        vault.add({ platform: 'bluesky', name: 'b2', credentials: { password: 'x' } })
      ).rejects.toThrow(/identifier/);
      vault.close();
    });

    it('rejects mastodon missing instance or accessToken', async () => {
      const vault = makeVault(home);
      await expect(
        vault.add({ platform: 'mastodon', name: 'm1', credentials: { accessToken: 'tok' } })
      ).rejects.toThrow(/instance/);
      await expect(
        vault.add({ platform: 'mastodon', name: 'm2', credentials: { instance: 'masto.social' } })
      ).rejects.toThrow(/accessToken/);
      vault.close();
    });

    it('rejects threads credentials up front', async () => {
      const vault = makeVault(home);
      await expect(
        vault.add({ platform: 'threads', name: 't1', credentials: {} })
      ).rejects.toThrow(/anonymous|no stored credentials/i);
      vault.close();
    });

    it('keeps db and sidecar files owner-only (0600)', async () => {
      const vault = makeVault(home);
      await vault.add({ platform: 'bluesky', name: 'b1', credentials: BSKY_CREDS });
      const dbPath = path.join(home, 'accounts.db');
      for (const suffix of ['', '-wal', '-shm']) {
        const p = `${dbPath}${suffix}`;
        if (fs.existsSync(p)) {
          expect(fs.statSync(p).mode & 0o777, p).toBe(0o600);
        }
      }
      vault.close();
    });

    it('replaces on duplicate (platform, name) with replace, keeping added_at', async () => {
      const vault = makeVault(home);
      await vault.add({ platform: 'bluesky', name: 'b1', credentials: BSKY_CREDS });
      const [first] = await vault.list();
      await new Promise((r) => setTimeout(r, 5));
      const second = await vault.add({
        platform: 'bsky', name: 'b1',
        credentials: { ...BSKY_CREDS, password: 'new-pass' },
        replace: true,
      });
      expect(second.replaced).toBe(true);
      const listed = await vault.list();
      expect(listed).toHaveLength(1);
      // addedAt survives the upsert — it is the account's birth time.
      expect(listed[0].addedAt).toBe(first.addedAt);
      vault.close();
    });

    it('rejects an http:// bluesky service or mastodon instance', async () => {
      const vault = makeVault(home);
      await expect(
        vault.add({ platform: 'bluesky', name: 'b1', credentials: { ...BSKY_CREDS, service: 'http://bsky.social' } })
      ).rejects.toThrow(/https/);
      await expect(
        vault.add({ platform: 'mastodon', name: 'm1', credentials: { instance: 'http://masto.social', accessToken: 't' } })
      ).rejects.toThrow(/https/);
      vault.close();
    });

    it('rejects an unparseable proxy and cookie names with separators', async () => {
      const vault = makeVault(home);
      await expect(
        vault.add({ platform: 'twitter', name: 'a1', credentials: { cookies: TWITTER_COOKIES }, proxy: 'http://[bad' })
      ).rejects.toThrow(/not a valid URL/);
      await expect(
        vault.add({ platform: 'twitter', name: 'a2', credentials: { cookies: [{ name: 'bad;name', value: 'x' }, { name: 'auth_token', value: 't' }] } })
      ).rejects.toThrow(/separator or whitespace/);
      vault.close();
    });

    it('rejects account names with control characters', async () => {
      const vault = makeVault(home);
      await expect(
        vault.add({ platform: 'bluesky', name: 'bad\nname', credentials: BSKY_CREDS })
      ).rejects.toThrow(/control characters/);
      vault.close();
    });

    it('canonicalizes bare proxies and rejects unsupported schemes', async () => {
      const vault = makeVault(home);
      // A bare host:port is stored with an http:// prefix so ProxyAgent
      // receives a parseable URL.
      const result = await vault.add({
        platform: 'twitter', name: 'px1',
        credentials: { cookies: TWITTER_COOKIES }, proxy: 'localhost:8080',
      });
      expect(result.proxy).toBe('localhost:8080');
      const [row] = await vault.list({ platform: 'twitter' });
      expect(row.proxy).toBe('localhost:8080');
      for (const scheme of ['ftp://px.local:21', 'file:///etc/passwd', 'gopher://px.local']) {
        await expect(
          vault.add({ platform: 'twitter', name: 'px2', credentials: { cookies: TWITTER_COOKIES }, proxy: scheme })
        ).rejects.toThrow(/unsupported scheme/);
      }
      vault.close();
    });

    it('rejects WHATWG scheme tricks on service/instance (http:host, HTTP:HOST, ftp://)', async () => {
      const vault = makeVault(home);
      // 'http:host'/'HTTP:HOST'/'http:/host' have no '://' so they get the
      // https prefix and fail URL parsing outright; 'ftp://' parses but is
      // not https. All must be rejected — none may reach the network.
      for (const service of ['http:host', 'http:\\host', 'HTTP:HOST', 'http:/host', 'ftp://host']) {
        await expect(
          vault.add({ platform: 'bluesky', name: 'trick', credentials: { ...BSKY_CREDS, service } })
        ).rejects.toThrow(/https|not a valid URL/);
      }
      await expect(
        vault.add({ platform: 'mastodon', name: 'trick2', credentials: { instance: 'http:host', accessToken: 't' } })
      ).rejects.toThrow(/https|not a valid/);
      // Bare host (no colon) still gets the https prefix; host:port without
      // an explicit scheme is ambiguous and rejected per the https rule.
      await vault.add({ platform: 'mastodon', name: 'bare', credentials: { instance: 'masto.social', accessToken: 't' } });
      await expect(
        vault.add({ platform: 'mastodon', name: 'bare2', credentials: { instance: 'masto.social:8443', accessToken: 't' } })
      ).rejects.toThrow(/https|not a valid/);
      vault.close();
    });

    it('validates cookie names AND values in both array and object-map shapes', async () => {
      const vault = makeVault(home);
      // Object-map names bypass nothing: separators rejected like arrays.
      await expect(
        vault.add({ platform: 'twitter', name: 'c1', credentials: { cookies: { 'bad;name': 'x', auth_token: 't' } } })
      ).rejects.toThrow(/separator or whitespace/);
      // A ';' inside a VALUE would inject extra pairs into the rebuilt header.
      await expect(
        vault.add({ platform: 'twitter', name: 'c2', credentials: { cookies: [{ name: 'auth_token', value: 'a; b' }] } })
      ).rejects.toThrow(/';' or control characters/);
      await expect(
        vault.add({ platform: 'twitter', name: 'c3', credentials: { cookies: { auth_token: 'x\ny' } } })
      ).rejects.toThrow(/';' or control characters/);
      vault.close();
    });
  });

  describe('list / get / remove', () => {
    it('list returns masked rows only — no credential material anywhere', async () => {
      const vault = makeVault(home);
      await vault.add({ platform: 'twitter', name: 'a1', credentials: { cookies: TWITTER_COOKIES }, proxy: 'http://u:p@px.local:3128' });
      await vault.add({ platform: 'bluesky', name: 'b1', credentials: BSKY_CREDS });
      await vault.add({ platform: 'mastodon', name: 'm1', credentials: MASTO_CREDS });

      const rows = await vault.list();
      expect(rows.map((r) => r.name).sort()).toEqual(['a1', 'b1', 'm1']);
      const json = JSON.stringify(rows);
      for (const secret of ['tok-abc', 'csrf-123', 'app-pass-xyz', 'masto-tok', 'alice.bsky.social', 'u:p@']) {
        expect(json).not.toContain(secret);
      }
      const a1 = rows.find((r) => r.name === 'a1');
      expect(a1.proxy).toBe('px.local:3128');
      vault.close();
    });

    it('filters list by platform', async () => {
      const vault = makeVault(home);
      await vault.add({ platform: 'twitter', name: 'a1', credentials: { cookies: TWITTER_COOKIES } });
      await vault.add({ platform: 'bluesky', name: 'b1', credentials: BSKY_CREDS });
      const rows = await vault.list({ platform: 'x' });
      expect(rows).toHaveLength(1);
      expect(rows[0].platform).toBe('twitter');
      vault.close();
    });

    it('remove misses throw and hits return the removed row', async () => {
      const vault = makeVault(home);
      await expect(vault.remove({ name: 'ghost' })).rejects.toThrow(/No account named/);
      await vault.add({ platform: 'bluesky', name: 'b1', credentials: BSKY_CREDS });
      const removed = await vault.remove({ name: 'b1' });
      expect(removed).toMatchObject({ removed: true, platform: 'bluesky', name: 'b1' });
      expect(await vault.list()).toHaveLength(0);
      vault.close();
    });

    it('ambiguous name across platforms requires platform', async () => {
      const vault = makeVault(home);
      await vault.add({ platform: 'twitter', name: 'same', credentials: { cookies: TWITTER_COOKIES } });
      await vault.add({ platform: 'bluesky', name: 'same', credentials: BSKY_CREDS });
      await expect(vault.get({ name: 'same' })).rejects.toThrow(/multiple platforms/);
      const one = await vault.get({ name: 'same', platform: 'bluesky' });
      expect(one.platform).toBe('bluesky');
      vault.close();
    });
  });

  describe('use', () => {
    it('writes cookies.json mode 0600 and backs up an existing one', async () => {
      const vault = makeVault(home);
      await vault.add({ platform: 'twitter', name: 'a1', credentials: { cookies: TWITTER_COOKIES } });

      // `use` writes to ~/.xactions (HOME redirect) — where the CLI reads.
      const sessionHome = path.join(home, '.xactions');
      fs.mkdirSync(sessionHome, { recursive: true });
      fs.writeFileSync(path.join(sessionHome, 'cookies.json'), JSON.stringify([{ name: 'old', value: '1' }]), { mode: 0o600 });

      const result = await vault.use({ name: 'a1' });
      expect(result).toMatchObject({ activated: 'a1', platform: 'twitter' });
      expect(result.backups).toHaveLength(1);

      const jar = JSON.parse(fs.readFileSync(path.join(sessionHome, 'cookies.json'), 'utf8'));
      expect(jar.some((c) => c.name === 'auth_token' && c.value === 'tok-abc')).toBe(true);
      expect(fs.statSync(path.join(sessionHome, 'cookies.json')).mode & 0o777).toBe(0o600);
      expect(fs.readFileSync(result.backups[0], 'utf8')).toContain('"old"');

      // Tokens mirrored into config.json like `xactions login` does.
      const config = JSON.parse(fs.readFileSync(path.join(sessionHome, 'config.json'), 'utf8'));
      expect(config.authToken).toBe('tok-abc');
      expect(config.csrfToken).toBe('csrf-123');

      // XACTIONS_HOME (= home here) is a second session dir: $XACTIONS_HOME
      // readers (src/utils/savedSession.js) get the activated session too.
      const cacheJar = JSON.parse(fs.readFileSync(path.join(home, 'cookies.json'), 'utf8'));
      expect(cacheJar.some((c) => c.name === 'auth_token' && c.value === 'tok-abc')).toBe(true);
      expect(fs.statSync(path.join(home, 'cookies.json')).mode & 0o777).toBe(0o600);
      vault.close();
    });

    it('aborts before touching the jar when config.json is corrupt', async () => {
      const vault = makeVault(home);
      await vault.add({ platform: 'twitter', name: 'a1', credentials: { cookies: TWITTER_COOKIES } });
      const sessionHome = path.join(home, '.xactions');
      fs.mkdirSync(sessionHome, { recursive: true });
      fs.writeFileSync(path.join(sessionHome, 'config.json'), '{ not json');
      fs.writeFileSync(path.join(sessionHome, 'cookies.json'), 'pre-existing', { mode: 0o600 });
      await expect(vault.use({ name: 'a1' })).rejects.toThrow(/not valid JSON/);
      // Jar untouched: activation half-applied nothing.
      expect(fs.readFileSync(path.join(sessionHome, 'cookies.json'), 'utf8')).toBe('pre-existing');
      vault.close();
    });

    it('rejects a config.json that parses but is not an object (5, [], "x")', async () => {
      for (const bad of ['5', '[]', '"x"', 'null']) {
        fs.rmSync(home, { recursive: true, force: true });
        fs.mkdirSync(home, { recursive: true });
        const vault = makeVault(home);
        await vault.add({ platform: 'twitter', name: 'a1', credentials: { cookies: TWITTER_COOKIES } });
        const sessionHome = path.join(home, '.xactions');
        fs.mkdirSync(sessionHome, { recursive: true });
        fs.writeFileSync(path.join(sessionHome, 'config.json'), bad);
        fs.writeFileSync(path.join(sessionHome, 'cookies.json'), 'pre-existing', { mode: 0o600 });
        await expect(vault.use({ name: 'a1' })).rejects.toThrow(/not a JSON object|not valid JSON/);
        expect(fs.readFileSync(path.join(sessionHome, 'cookies.json'), 'utf8')).toBe('pre-existing');
        vault.close();
      }
    });

    it('does not let a corrupt SECOND session dir leave the first switched', async () => {
      // XACTIONS_HOME (home here) is the second session dir. Corrupt ITS
      // config.json: use() must abort before touching ~/.xactions at all.
      const vault = makeVault(home);
      await vault.add({ platform: 'twitter', name: 'a1', credentials: { cookies: TWITTER_COOKIES } });
      fs.writeFileSync(path.join(home, 'config.json'), '{ corrupt');
      await expect(vault.use({ name: 'a1' })).rejects.toThrow(/not valid JSON/);
      expect(fs.existsSync(path.join(home, '.xactions', 'cookies.json'))).toBe(false);
      vault.close();
    });

    it('jar without ct0 deletes csrfToken from config.json, keeps other keys', async () => {
      const vault = makeVault(home);
      await vault.add({ platform: 'twitter', name: 'a1', credentials: { cookies: 'auth_token=tok-only' } });
      const sessionHome = path.join(home, '.xactions');
      fs.mkdirSync(sessionHome, { recursive: true });
      fs.writeFileSync(path.join(sessionHome, 'config.json'), JSON.stringify({ authToken: 'old', csrfToken: 'old-csrf', theme: 'dark' }));
      await vault.use({ name: 'a1' });
      const config = JSON.parse(fs.readFileSync(path.join(sessionHome, 'config.json'), 'utf8'));
      expect(config.authToken).toBe('tok-only');
      expect('csrfToken' in config).toBe(false);
      expect(config.theme).toBe('dark');
      vault.close();
    });

    it('rejects non-twitter accounts', async () => {
      const vault = makeVault(home);
      await vault.add({ platform: 'bluesky', name: 'b1', credentials: BSKY_CREDS });
      await expect(vault.use({ name: 'b1' })).rejects.toThrow(/Only twitter/);
      vault.close();
    });
  });

  describe('test', () => {
    it('returns ok:true with a reason and touches last_used', async () => {
      const vault = makeVault(home);
      await vault.add({ platform: 'bluesky', name: 'b1', credentials: BSKY_CREDS });
      const result = await vault.test({ name: 'b1' });
      expect(result).toMatchObject({ platform: 'bluesky', name: 'b1', ok: true });
      expect(result.reason).toBeTruthy();
      const [row] = await vault.list();
      expect(row.lastUsedAt).toBeTruthy();
      vault.close();
    });

    it('returns ok:false on bad credentials without locking or removing', async () => {
      const vault = makeVault(home, {
        fetchImpl: fakeFetch({ 'createSession': { status: 401, body: { message: 'AuthenticationRequired' } } }),
      });
      await vault.add({ platform: 'bluesky', name: 'b1', credentials: BSKY_CREDS });
      const result = await vault.test({ name: 'b1' });
      expect(result.ok).toBe(false);
      expect(result.reason).toContain('401');
      expect(await vault.list()).toHaveLength(1);
      // A failed check is not a use — last_used stays untouched.
      const [row] = await vault.list();
      expect(row.lastUsedAt).toBeNull();
      vault.close();
    });

    it('mastodon test hits verify_credentials with the bearer token', async () => {
      let seenAuth;
      const vault = makeVault(home, {
        fetchImpl: async (url, init) => {
          if (String(url).includes('verify_credentials')) {
            seenAuth = init.headers.Authorization;
            return { ok: true, status: 200, json: async () => ({ acct: 'alice' }) };
          }
          return { ok: false, status: 599, json: async () => ({}) };
        },
      });
      await vault.add({ platform: 'mastodon', name: 'm1', credentials: MASTO_CREDS });
      const result = await vault.test({ name: 'm1' });
      expect(result.ok).toBe(true);
      expect(seenAuth).toBe('Bearer masto-tok');
      vault.close();
    });

    it('twitter test delegates to the injected checker with a cookie header', async () => {
      let seenHeader;
      const vault = makeVault(home, {
        twitterTest: async (header, _proxy) => {
          seenHeader = header;
          return { ok: false, reason: 'HTTP 403' };
        },
      });
      await vault.add({ platform: 'twitter', name: 'a1', credentials: { cookies: TWITTER_COOKIES } });
      const result = await vault.test({ name: 'a1' });
      expect(result.ok).toBe(false);
      expect(result.reason).toBe('HTTP 403');
      expect(seenHeader).toContain('auth_token=tok-abc');
      vault.close();
    });
  });

  describe('MCP handlers', () => {
    it('x_accounts_add prefers credentials_file so secrets stay out of args', async () => {
      const credsFile = path.join(home, 'bsky.json');
      fs.writeFileSync(credsFile, JSON.stringify(BSKY_CREDS));
      const result = await toolMap.x_accounts_add({
        platform: 'bluesky', name: 'mcp-b1', credentials_file: credsFile,
      });
      expect(result).toMatchObject({ platform: 'bluesky', name: 'mcp-b1', replaced: false });
      const rows = await toolMap.x_accounts_list({});
      const row = rows.find((r) => r.name === 'mcp-b1');
      expect(row).toBeTruthy();
      expect(JSON.stringify(rows)).not.toContain('app-pass-xyz');
    });

    it('x_accounts_add reads cookies_file for twitter', async () => {
      const cookieFile = path.join(home, 'cookies.txt');
      fs.writeFileSync(cookieFile, TWITTER_COOKIES);
      const result = await toolMap.x_accounts_add({
        platform: 'twitter', name: 'mcp-t1', cookies_file: cookieFile,
      });
      expect(result.platform).toBe('twitter');
    });

    it('x_accounts_add surfaces a clear error for a missing file', async () => {
      await expect(
        toolMap.x_accounts_add({ platform: 'bluesky', name: 'x', credentials_file: '/no/such/file.json' })
      ).rejects.toThrow(/cannot read credentials_file/);
    });

    it('x_accounts_use activates a twitter account and writes the jar', async () => {
      const cookieFile = path.join(home, 'mcp-cookies.txt');
      fs.writeFileSync(cookieFile, TWITTER_COOKIES);
      await toolMap.x_accounts_add({ platform: 'twitter', name: 'mcp-use', cookies_file: cookieFile });
      const result = await toolMap.x_accounts_use({ name: 'mcp-use' });
      expect(result).toMatchObject({ activated: 'mcp-use', platform: 'twitter' });
      const jar = JSON.parse(fs.readFileSync(path.join(home, '.xactions', 'cookies.json'), 'utf8'));
      expect(jar.some((c) => c.name === 'auth_token' && c.value === 'tok-abc')).toBe(true);
    });

    it('x_accounts_remove deletes only the named account', async () => {
      await toolMap.x_accounts_add({ platform: 'bluesky', name: 'mcp-rm', identifier: BSKY_CREDS.identifier, password: BSKY_CREDS.password });
      const removed = await toolMap.x_accounts_remove({ name: 'mcp-rm' });
      expect(removed.removed).toBe(true);
      const rows = await toolMap.x_accounts_list({});
      expect(rows.some((r) => r.name === 'mcp-rm')).toBe(false);
    });

    it('x_accounts_test reports failure without leaking secrets', async () => {
      // 127.0.0.1:1 refuses immediately — no external network, deterministic.
      await toolMap.x_accounts_add({
        platform: 'bluesky', name: 'mcp-test',
        identifier: BSKY_CREDS.identifier, password: BSKY_CREDS.password,
        service: 'https://127.0.0.1:1',
      });
      const result = await toolMap.x_accounts_test({ name: 'mcp-test' });
      expect(result.ok).toBe(false);
      expect(result.reason).toBeTruthy();
      expect(JSON.stringify(result)).not.toContain('app-pass-xyz');
    });
  });

  describe('MCP server surface', () => {
    it('all five x_accounts_* tools are declared in TOOLS', async () => {
      const { TOOLS } = await import('../src/mcp/server.js');
      const names = new Set(TOOLS.map((t) => t.name));
      for (const n of ['x_accounts_add', 'x_accounts_list', 'x_accounts_remove', 'x_accounts_use', 'x_accounts_test']) {
        expect(names.has(n), `${n} missing from TOOLS`).toBe(true);
      }
    });

    it('executeTool dispatches x_accounts_list in remote mode (localTools null)', async () => {
      const { executeTool } = await import('../src/mcp/server.js');
      // No options.localTools, no MODE=local: the early dispatch must lazily
      // import local-tools.js. Empty vault under the temp XACTIONS_HOME.
      const result = await executeTool('x_accounts_list', {});
      expect(Array.isArray(result)).toBe(true);
    });
  });

  describe('review fixes (PR #197)', () => {
    it('bluesky test logs in against bsky.social by default, not the read-only AppView', async () => {
      let seenUrl;
      const vault = makeVault(home, {
        fetchImpl: async (url) => {
          seenUrl = String(url);
          return { ok: true, status: 200, json: async () => ({ accessJwt: 'jwt' }) };
        },
      });
      await vault.add({ platform: 'bluesky', name: 'b1', credentials: BSKY_CREDS });
      await vault.test({ name: 'b1' });
      expect(seenUrl).toBe('https://bsky.social/xrpc/com.atproto.server.createSession');
      vault.close();
    });

    it('encrypts credentials at rest when XACTIONS_VAULT_KEY is set', async () => {
      const vault = makeVault(home, { env: { XACTIONS_VAULT_KEY: 'correct horse battery' } });
      const added = await vault.add({ platform: 'bluesky', name: 'b1', credentials: BSKY_CREDS });
      expect(added.encrypted).toBe(true);
      vault.close();

      const Database = (await import('better-sqlite3')).default;
      const db = new Database(path.join(home, 'accounts.db'), { readonly: true });
      const { credentials } = db.prepare('SELECT credentials FROM vault_accounts').get();
      db.close();
      expect(credentials).not.toContain('app-pass-xyz');
      expect(credentials).not.toContain('alice.bsky.social');
      expect(JSON.parse(credentials).encryption).toBe('aes-256-gcm/scrypt');

      // The same key reads it back; list reports it as encrypted.
      const reopened = makeVault(home, { env: { XACTIONS_VAULT_KEY: 'correct horse battery' } });
      expect((await reopened.test({ name: 'b1' })).ok).toBe(true);
      expect((await reopened.list())[0].encrypted).toBe(true);
      reopened.close();
    });

    it('falls back to XACTIONS_ORG_KEY so one passphrase covers org sessions and the vault', async () => {
      const vault = makeVault(home, { env: { XACTIONS_ORG_KEY: 'org-pass' } });
      expect((await vault.add({ platform: 'bluesky', name: 'b1', credentials: BSKY_CREDS })).encrypted).toBe(true);
      vault.close();
    });

    it('refuses to read an encrypted account without the key, and with the wrong key', async () => {
      const vault = makeVault(home, { env: { XACTIONS_VAULT_KEY: 'right' } });
      await vault.add({ platform: 'twitter', name: 'a1', credentials: { cookies: TWITTER_COOKIES } });
      vault.close();

      const noKey = makeVault(home, { env: {} });
      await expect(noKey.use({ name: 'a1' })).rejects.toThrow(/XACTIONS_VAULT_KEY/);
      noKey.close();

      const wrongKey = makeVault(home, { env: { XACTIONS_VAULT_KEY: 'wrong' } });
      await expect(wrongKey.use({ name: 'a1' })).rejects.toThrow(/passphrase/);
      wrongKey.close();
    });

    it('stores plain JSON without a key and says so in add and list', async () => {
      const vault = makeVault(home, { env: {} });
      const added = await vault.add({ platform: 'bluesky', name: 'b1', credentials: BSKY_CREDS });
      expect(added.encrypted).toBe(false);
      expect((await vault.list())[0].encrypted).toBe(false);
      vault.close();
    });

    it('refuses to silently replace an existing account unless replace is passed', async () => {
      const vault = makeVault(home);
      await vault.add({ platform: 'bluesky', name: 'b1', credentials: BSKY_CREDS });
      await expect(
        vault.add({ platform: 'bluesky', name: 'b1', credentials: { ...BSKY_CREDS, password: 'other' } })
      ).rejects.toThrow(/already exists.*replace/i);
      const replaced = await vault.add({
        platform: 'bluesky', name: 'b1', credentials: { ...BSKY_CREDS, password: 'other' }, replace: true,
      });
      expect(replaced.replaced).toBe(true);
      vault.close();
    });

    it('x_accounts_add does not echo the contents of a file that is not JSON', async () => {
      const secretFile = path.join(home, 'not-json.txt');
      fs.writeFileSync(secretFile, 'root:x:0:0:root:/root:/bin/bash\n');
      const error = await toolMap.x_accounts_add({
        platform: 'bluesky', name: 'x', credentials_file: secretFile,
      }).catch((e) => e);
      expect(error).toBeInstanceOf(Error);
      expect(error.message).toMatch(/not valid JSON/);
      expect(error.message).not.toContain('root');
    });

    it('x_accounts_add does not echo a cookies_file that fails to parse', async () => {
      const secretFile = path.join(home, 'broken.json');
      fs.writeFileSync(secretFile, '[{"name": "hunter2-secret", ');
      const error = await toolMap.x_accounts_add({
        platform: 'twitter', name: 'x', cookies_file: secretFile,
      }).catch((e) => e);
      expect(error).toBeInstanceOf(Error);
      expect(error.message).not.toContain('hunter2');
    });

    it('two switches in a row keep the session you started with', async () => {
      const vault = makeVault(home);
      await vault.add({ platform: 'twitter', name: 'a1', credentials: { cookies: TWITTER_COOKIES } });
      await vault.add({ platform: 'twitter', name: 'a2', credentials: { cookies: 'auth_token=tok-two; ct0=csrf-two' } });
      const sessionHome = path.join(home, '.xactions');
      fs.mkdirSync(sessionHome, { recursive: true });
      fs.writeFileSync(path.join(sessionHome, 'cookies.json'), JSON.stringify([{ name: 'auth_token', value: 'original' }]));

      const first = await vault.use({ name: 'a1' });
      const second = await vault.use({ name: 'a2' });
      expect(first.backups.length).toBeGreaterThan(0);
      expect(second.backups.length).toBeGreaterThan(0);

      const backups = fs.readdirSync(sessionHome).filter((f) => f.startsWith('cookies.json.bak'));
      const contents = backups.map((f) => fs.readFileSync(path.join(sessionHome, f), 'utf8'));
      expect(contents.some((c) => c.includes('original'))).toBe(true);
      expect(contents.some((c) => c.includes('tok-abc'))).toBe(true);
      for (const f of backups) expect(fs.statSync(path.join(sessionHome, f)).mode & 0o777).toBe(0o600);
      vault.close();
    });

    it('re-activating the account that is already live writes no backup', async () => {
      const vault = makeVault(home);
      await vault.add({ platform: 'twitter', name: 'a1', credentials: { cookies: TWITTER_COOKIES } });
      await vault.use({ name: 'a1' });
      const again = await vault.use({ name: 'a1' });
      expect(again.backups).toEqual([]);
      vault.close();
    });
  });
});

describe('xactions accounts CLI', () => {
  let home;

  function cli(args) {
    return execFileSync(process.execPath, [CLI, ...args], {
      env: { ...process.env, XACTIONS_HOME: home, HOME: home, FORCE_COLOR: '0', XACTIONS_VAULT_KEY: '', XACTIONS_ORG_KEY: '' },
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  }

  function cliError(args) {
    try {
      cli(args);
      return null;
    } catch (error) {
      return { status: error.status, stderr: error.stderr, stdout: error.stdout };
    }
  }

  beforeEach(async () => {
    home = await fsp.mkdtemp(path.join(os.tmpdir(), 'xactions-acctcli-'));
  });

  afterEach(async () => {
    await fsp.rm(home, { recursive: true, force: true });
  });

  it('add twitter via cookies-file then list shows name and proxy host, no secrets', async () => {
    const cookieFile = path.join(home, 'cookies.txt');
    fs.writeFileSync(cookieFile, TWITTER_COOKIES);

    cli(['accounts', 'add', 'a1', '--platform', 'twitter', '--cookies-file', cookieFile, '--proxy', 'http://u:p@px.local:8080', '--json']);
    const out = cli(['accounts', 'list', '--json']);
    const rows = JSON.parse(out);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ platform: 'twitter', name: 'a1', proxy: 'px.local:8080' });
    expect(out).not.toContain('tok-abc');
    expect(out).not.toContain('u:p@');
  });

  it('use activates the twitter account session (cookies.json written)', async () => {
    const cookieFile = path.join(home, 'cookies.txt');
    fs.writeFileSync(cookieFile, TWITTER_COOKIES);
    cli(['accounts', 'add', 'a1', '--platform', 'twitter', '--cookies-file', cookieFile]);
    cli(['accounts', 'use', 'a1']);
    const jar = JSON.parse(fs.readFileSync(path.join(home, '.xactions', 'cookies.json'), 'utf8'));
    expect(jar.some((c) => c.name === 'auth_token' && c.value === 'tok-abc')).toBe(true);
  });

  it('threads add fails naming the supported platforms', async () => {
    const err = cliError(['accounts', 'add', 't1', '--platform', 'threads', '--json']);
    expect(err.status).not.toBe(0);
    const payload = JSON.parse(err.stdout || err.stderr);
    expect(payload.error).toMatch(/anonymous|no stored credentials/i);
    expect(payload.error).toContain('twitter');
  });

  it('remove of a missing account exits non-zero', async () => {
    const err = cliError(['accounts', 'remove', 'ghost', '--json']);
    expect(err.status).not.toBe(0);
    expect(JSON.parse(err.stdout).error).toMatch(/No account named/);
  });

  it('bare `accounts` lists like `accounts list`', async () => {
    const cookieFile = path.join(home, 'cookies.txt');
    fs.writeFileSync(cookieFile, TWITTER_COOKIES);
    cli(['accounts', 'add', 'a1', '--platform', 'x', '--cookies-file', cookieFile]);
    const out = cli(['accounts']);
    expect(out).toContain('a1');
    expect(out).toContain('twitter');
  });

  it('accounts test exits 1 when the credential check fails', async () => {
    // bluesky against a port that refuses instantly — no external network.
    cli(['accounts', 'add', 'bad1', '--platform', 'bluesky', '--identifier', 'a.bsky.social',
      '--password', 'wrong', '--service', 'https://127.0.0.1:1']);
    const err = cliError(['accounts', 'test', 'bad1']);
    expect(err.status).toBe(1);
  });

  it('accounts add --credentials-file loads bluesky creds from JSON', async () => {
    const credsFile = path.join(home, 'creds.json');
    fs.writeFileSync(credsFile, JSON.stringify(BSKY_CREDS));
    cli(['accounts', 'add', 'b1', '--platform', 'bluesky', '--credentials-file', credsFile, '--json']);
    const rows = JSON.parse(cli(['accounts', 'list', '--json']));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ platform: 'bluesky', name: 'b1' });
    expect(JSON.stringify(rows)).not.toContain('app-pass-xyz');
  });

  it('accounts add gives --credentials-file precedence over --cookies-file (MCP parity)', async () => {
    // Twitter: credentials-file carries the real jar; cookies-file carries
    // garbage that must be ignored entirely.
    const credsFile = path.join(home, 'creds.json');
    fs.writeFileSync(credsFile, JSON.stringify({ cookies: [{ name: 'auth_token', value: 'file-wins-token' }, { name: 'ct0', value: 'file-wins-csrf' }] }));
    const cookiesFile = path.join(home, 'garbage-cookies.txt');
    fs.writeFileSync(cookiesFile, 'this is not a cookie file');
    cli(['accounts', 'add', 't-pre', '--platform', 'twitter',
         '--credentials-file', credsFile, '--cookies-file', cookiesFile, '--json']);
    cli(['accounts', 'use', 't-pre', '--platform', 'twitter', '--json']);
    const jar = JSON.parse(fs.readFileSync(path.join(home, '.xactions', 'cookies.json'), 'utf8'));
    const auth = jar.find((c) => c.name === 'auth_token');
    expect(auth.value).toBe('file-wins-token');
  });

  it('add refuses to overwrite an existing account without --replace', async () => {
    const credsFile = path.join(home, 'bsky.json');
    fs.writeFileSync(credsFile, JSON.stringify({ identifier: 'a.bsky.social', password: 'p1' }));
    cli(['accounts', 'add', 'b1', '--platform', 'bluesky', '--credentials-file', credsFile]);
    const refused = cliError(['accounts', 'add', 'b1', '--platform', 'bluesky', '--credentials-file', credsFile]);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toMatch(/already exists/);
    const out = cli(['accounts', 'add', 'b1', '--platform', 'bluesky', '--credentials-file', credsFile, '--replace', '--json']);
    expect(JSON.parse(out)).toMatchObject({ replaced: true });
  });

  it('add encrypts when XACTIONS_VAULT_KEY is in the environment, and list shows it', async () => {
    const credsFile = path.join(home, 'bsky.json');
    fs.writeFileSync(credsFile, JSON.stringify({ identifier: 'a.bsky.social', password: 'p1' }));
    const env = { ...process.env, XACTIONS_HOME: home, HOME: home, FORCE_COLOR: '0', XACTIONS_VAULT_KEY: 'cli-pass', XACTIONS_ORG_KEY: '' };
    const run = (args) => execFileSync(process.execPath, [CLI, ...args], { env, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] });
    expect(JSON.parse(run(['accounts', 'add', 'b1', '--platform', 'bluesky', '--credentials-file', credsFile, '--json'])).encrypted).toBe(true);
    expect(JSON.parse(run(['accounts', 'list', '--json']))[0].encrypted).toBe(true);
  });
});

describe('SUPPORTED_PLATFORMS', () => {
  it('is exactly twitter, bluesky, mastodon', () => {
    expect([...SUPPORTED_PLATFORMS]).toEqual(['twitter', 'bluesky', 'mastodon']);
  });
});
