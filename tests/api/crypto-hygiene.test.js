// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * Pins the cryptographic hygiene of the API helpers: authenticated encryption
 * with a read path for the earlier CBC format, and the JWT secret length check.
 *
 * @license Apache-2.0
 */

import { describe, it, expect, beforeAll } from 'vitest';
import crypto from 'node:crypto';
import { encrypt, decrypt } from '../../api/utils/security.js';
import { isStrongJwtSecret, MIN_JWT_SECRET_LENGTH } from '../../api/utils/secrets.js';

describe('api/utils/security encrypt and decrypt', () => {
  beforeAll(() => {
    process.env.JWT_SECRET = 'a'.repeat(64);
  });

  it('writes AES-256-GCM with a 12-byte IV and a 16-byte tag', () => {
    const sealed = encrypt('auth_token=abc123');
    const [prefix, iv, tag, data] = sealed.split(':');
    expect(prefix).toBe('gcm');
    expect(Buffer.from(iv, 'hex')).toHaveLength(12);
    expect(Buffer.from(tag, 'hex')).toHaveLength(16);
    expect(data.length).toBeGreaterThan(0);
  });

  it('round-trips and never repeats an IV', () => {
    const a = encrypt('same plaintext');
    const b = encrypt('same plaintext');
    expect(a).not.toBe(b);
    expect(decrypt(a)).toBe('same plaintext');
    expect(decrypt(b)).toBe('same plaintext');
  });

  it('rejects a tampered ciphertext and a tampered tag', () => {
    const [prefix, iv, tag, data] = encrypt('secret cookie').split(':');
    const flipped = (hex) => (hex[0] === '0' ? '1' : '0') + hex.slice(1);
    expect(decrypt([prefix, iv, tag, flipped(data)].join(':'))).toBeNull();
    expect(decrypt([prefix, iv, flipped(tag), data].join(':'))).toBeNull();
  });

  it('still opens values stored in the earlier AES-256-CBC format', () => {
    const key = crypto.createHash('sha256').update(process.env.JWT_SECRET).digest();
    const iv = crypto.randomBytes(16);
    const cipher = crypto.createCipheriv('aes-256-cbc', key, iv);
    const legacy = iv.toString('hex') + ':' + cipher.update('old value', 'utf8', 'hex') + cipher.final('hex');
    expect(decrypt(legacy)).toBe('old value');
  });

  it('returns null for empty or malformed input', () => {
    expect(encrypt('')).toBeNull();
    expect(decrypt('')).toBeNull();
    expect(decrypt('gcm:only:three')).toBeNull();
    expect(decrypt('nonsense')).toBeNull();
  });
});

describe('isStrongJwtSecret', () => {
  it('accepts 256-bit hex secrets and rejects short or missing ones', () => {
    expect(MIN_JWT_SECRET_LENGTH).toBe(32);
    expect(isStrongJwtSecret(crypto.randomBytes(32).toString('hex'))).toBe(true);
    expect(isStrongJwtSecret('a'.repeat(32))).toBe(true);
    expect(isStrongJwtSecret('short-secret')).toBe(false);
    expect(isStrongJwtSecret(undefined)).toBe(false);
  });
});
