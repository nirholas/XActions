// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * Tests: contract-address detection in the watcher scripts.
 *
 * The watchers (browser/*Watch.js) are self-contained console scripts, so each
 * carries its own copy of the detector. This loads section 6 of caWatch.js as
 * written, runs the cases a sniper bot depends on, and checks every other copy
 * of the detector is the same code, so a fix cannot land in one file only.
 *
 * @author nich (@nichxbt)
 * @license Apache-2.0
 */

import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const BROWSER = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'browser');
const read = (f) => readFileSync(join(BROWSER, f), 'utf8');

/** Section 6 of a watcher: everything between its heading and the next section. */
function section6(source) {
  const start = source.indexOf('// 6. CONTRACT ADDRESS DETECTION');
  const end = source.indexOf('\n  // 7. ', start);
  if (start === -1 || end === -1) throw new Error('section 6 not found');
  // Back up to the separator line above "// 7." so it is not half included.
  return source.slice(start, source.lastIndexOf('\n', end - 1));
}

/** The parts every copy must share: the link rules, the scanner and the Solana check. */
function core(source) {
  const rules = source.slice(source.indexOf('const URL_RULES = ['), source.indexOf('return Array.from(found.values());'));
  const solStart = source.indexOf('function isSolanaAddress');
  const sol = solStart === -1 ? '' : source.slice(solStart, source.indexOf('\n  }\n', solStart));
  return { rules, sol };
}

const { detectAddresses } = new Function(`${section6(read('caWatch.js'))}\nreturn { detectAddresses };`)();
const detect = (value, kind = 'text') => detectAddresses([{ kind, value, source: kind === 'url' ? 'post_link' : 'post' }]);

const MINT = '7E3Z4LP9vCchVxkGdTyW5MAF2Kqs81qSdYzLmbRRpump';
const SOL = 'So11111111111111111111111111111111111111112';
const EVM = '0x6B175474E89094C44Da98b954EedeAC495271d0F';

describe('contract address detection (caWatch section 6)', () => {
  it('reads a pump.fun link as a pump.fun token', () => {
    expect(detect(`buy pump.fun/coin/${MINT}`)).toEqual([
      expect.objectContaining({ address: MINT, chain: 'solana', pumpfun: true, via: 'pump.fun', maybePair: false }),
    ]);
  });

  it('does not read a look-alike host as pump.fun', () => {
    const [hit] = detect(`notpump.fun/coin/${SOL}`);
    expect(hit).toMatchObject({ address: SOL, pumpfun: false, via: '' });
  });

  it('flags an address seen only in a DexScreener or Photon link as a possible pair', () => {
    expect(detect(`https://dexscreener.com/solana/${SOL}`, 'url')[0]).toMatchObject({ via: 'dexscreener', maybePair: true });
    expect(detect(`photon-sol.tinyastro.io/en/lp/${SOL}`)[0]).toMatchObject({ via: 'photon', maybePair: true });
    expect(detect(`https://dexscreener.com/ethereum/${EVM}`, 'url')[0]).toMatchObject({ chain: 'ethereum', maybePair: true });
  });

  it('clears the pair flag when the same address is also posted as text', () => {
    const hits = detectAddresses([
      { kind: 'url', value: `https://dexscreener.com/solana/${SOL}`, source: 'post_link' },
      { kind: 'text', value: `CA ${SOL}`, source: 'post' },
    ]);
    expect(hits).toHaveLength(1);
    expect(hits[0].maybePair).toBe(false);
  });

  it('takes the chain from an explorer link and keeps one entry per address', () => {
    const hits = detect(`etherscan.io/token/${EVM} and raw ${EVM}`);
    expect(hits).toEqual([expect.objectContaining({ address: EVM, chain: 'ethereum', via: 'etherscan', maybePair: false })]);
  });

  it('accepts a pump.fun mint whose body has no digit', () => {
    // A valid 32-byte key; the "not all letters" filter used to drop these.
    const letters = 'GjbBAzKNNqCMeTsyoGqXkfXcHqwkQxHNhgkuAvwrpump';
    expect(detect(`CA: ${letters}`).map((h) => h.address)).toContain(letters);
  });

  it('ignores base58-looking text that is not a 32-byte key', () => {
    expect(detect('thisisnotanaddressbutlooksbase58ish')).toEqual([]);
    expect(detect(`sig ${'5'.repeat(88)}`)).toEqual([]);
  });
});

describe('every watcher carries the same detector', () => {
  const files = readdirSync(BROWSER).filter((f) => f.endsWith('.js') && read(f).includes('const TEXT_LINK_RE = new RegExp('));
  const reference = core(read('caWatch.js'));

  it('found the copies', () => {
    expect(files.length).toBeGreaterThan(10);
  });

  it.each(files)('%s matches caWatch.js', (file) => {
    const mine = core(read(file));
    expect(mine.rules, `${file}: link rules or detectAddresses differ from caWatch.js`).toBe(reference.rules);
    if (mine.sol) expect(mine.sol, `${file}: isSolanaAddress differs from caWatch.js`).toBe(reference.sol);
  });
});
