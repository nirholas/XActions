// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * Bug fixes the 2026-11-27 browser/ merge made while folding duplicate console
 * scripts together, ported back into the separate copies that live on main.
 *
 * 1. Full-page navigation: assigning window.location.href reloads x.com and
 *    ends a pasted console script before its next step. The scripts now move
 *    through the single-page app with history.pushState plus popstate.
 * 2. Protected list: src/automation/protectActiveUsers.js saved only through
 *    Core storage (key xactions_xactions_protected_users), so smart-unfollow,
 *    which reads the raw xactions_protected_users list, never saw it.
 * 3. browser/unfollowback.js dry runs wrote the processed list, so the next
 *    live run skipped every account the preview had only looked at.
 * 4. sendDirectMessage matched recipients by substring, so "john" could select
 *    "johnny" and send the message to the wrong person.
 *
 * @vitest-environment jsdom
 * @vitest-environment-options { "url": "https://x.com/" }
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => readFileSync(join(root, rel), 'utf8');

beforeEach(() => {
  document.body.innerHTML = '';
  window.localStorage.clear();
  window.history.replaceState({}, '', 'https://x.com/');
  delete window.XActions;
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('console scripts navigate inside the app instead of reloading', () => {
  const NAVIGATING = [
    'src/automation/followEngagers.js',
    'src/automation/protectActiveUsers.js',
    'src/automation/growthSuite.js',
    'src/automation/keywordFollow.js',
    'browser/massBlock.js',
    'scripts/massBlock.js',
  ];

  /** Pull the spaNavigate helper out of a script and bind it to a fake window. */
  function loadHelper(rel, fakeWindow) {
    const source = read(rel);
    const match = source.match(/const spaNavigate = \(url\) => \{[\s\S]*?\n {2}\};/);
    expect(match, `${rel} defines spaNavigate`).toBeTruthy();
    return new Function('window', 'PopStateEvent', `${match[0]}\nreturn spaNavigate;`)(
      fakeWindow,
      window.PopStateEvent,
    );
  }

  function fakeWindow(href) {
    const url = new URL(href);
    return {
      location: { href: url.href, origin: url.origin },
      history: { pushState: vi.fn() },
      dispatchEvent: vi.fn(),
    };
  }

  it.each(NAVIGATING)('%s only assigns location.href as the cross-origin fallback', (rel) => {
    const source = read(rel);
    const assignments = source.match(/window\.location\.href = /g) || [];
    expect(assignments).toHaveLength(1);
    expect(source).toMatch(/\} catch \{[^\n]*\}\n\s*window\.location\.href = url;\n\s*\};/);
    expect(source).toMatch(/spaNavigate\(/);
  });

  it.each(NAVIGATING)('%s pushes same-origin URLs and fires popstate', (rel) => {
    const win = fakeWindow('https://x.com/me/status/1');
    const spaNavigate = loadHelper(rel, win);

    spaNavigate('https://x.com/me/status/1/likes');

    expect(win.history.pushState).toHaveBeenCalledWith({}, '', 'https://x.com/me/status/1/likes');
    expect(win.dispatchEvent).toHaveBeenCalledTimes(1);
    expect(win.dispatchEvent.mock.calls[0][0].type).toBe('popstate');
    expect(win.location.href).toBe('https://x.com/me/status/1');
  });

  it.each(NAVIGATING)('%s resolves relative paths and skips a no-op push', (rel) => {
    const win = fakeWindow('https://x.com/search?q=a');
    const spaNavigate = loadHelper(rel, win);

    spaNavigate('/search?q=b&f=user');
    expect(win.history.pushState).toHaveBeenCalledWith({}, '', 'https://x.com/search?q=b&f=user');

    win.history.pushState.mockClear();
    spaNavigate('https://x.com/search?q=a');
    expect(win.history.pushState).not.toHaveBeenCalled();
    expect(win.dispatchEvent).toHaveBeenCalledTimes(1);
  });

  it.each(NAVIGATING)('%s falls back to a full load for another origin', (rel) => {
    const win = fakeWindow('https://x.com/home');
    const spaNavigate = loadHelper(rel, win);

    spaNavigate('https://twitter.com/home');

    expect(win.history.pushState).not.toHaveBeenCalled();
    expect(win.location.href).toBe('https://twitter.com/home');
  });
});

describe('src/automation/protectActiveUsers.js shares its list with smart-unfollow', () => {
  function paste() {
    new Function(read('src/automation/core.js'))();
    new Function(read('src/automation/protectActiveUsers.js'))();
  }

  it('writes the raw xactions_protected_users list smart-unfollow reads', () => {
    document.body.innerHTML =
      '<div data-testid="SideNav_AccountSwitcher_Button">NASA @NASA</div>';
    paste();

    window.XActions.ActiveUsers.clearProtected();

    const shared = JSON.parse(window.localStorage.getItem('xactions_protected_users'));
    expect(shared).toMatchObject({ myUsername: 'nasa', totalProtected: 0, users: [] });
    expect(typeof shared.savedAt).toBe('string');
  });

  it('reads users the scripts/twitter variant saved to the shared list', () => {
    const savedAt = new Date().toISOString();
    window.localStorage.setItem('xactions_protected_users', JSON.stringify({
      savedAt,
      users: [{ username: 'Esa', engagementCount: 3, engagementTypes: ['like', 'reply'] }],
    }));
    paste();

    const list = window.XActions.ActiveUsers.getProtected();
    expect(list.esa).toMatchObject({ count: 3, engagements: ['like', 'reply'] });
    expect(window.XActions.ActiveUsers.isProtected('@Esa')).toBe(true);
  });
});

describe('browser/unfollowback.js dry runs leave the processed list alone', () => {
  async function runWith(overrides) {
    let source = read('browser/unfollowback.js');
    for (const [key, value] of Object.entries(overrides)) {
      const re = new RegExp(`(\\n\\s+${key}: )[^,]+,`);
      expect(source).toMatch(re);
      source = source.replace(re, `$1${value},`);
    }
    window.history.replaceState({}, '', 'https://x.com/me/following');
    document.body.innerHTML = `
      <div data-testid="UserCell">
        <a href="/esa" role="link"><span>@esa</span></a>
        <span data-testid="userFollowIndicator">Follows you</span>
      </div>`;
    window.scrollTo = vi.fn();
    vi.useFakeTimers();
    new Function(source)();
    await vi.runAllTimersAsync();
  }

  it('does not persist processed accounts in a dry run', async () => {
    await runWith({ dryRun: 'true', exportOnComplete: 'false', maxEmptyScrolls: '1' });
    expect(window.localStorage.getItem('xactions_unfollowback')).toBeNull();
  });

  it('still persists processed accounts in a live run', async () => {
    await runWith({ dryRun: 'false', exportOnComplete: 'false', maxEmptyScrolls: '1' });
    const saved = JSON.parse(window.localStorage.getItem('xactions_unfollowback'));
    expect(saved.processed).toContain('esa');
  });
});

describe('sendDirectMessage selects the exact recipient handle', () => {
  const COPIES = ['browser/sendDirectMessage.js', 'scripts/sendDirectMessage.js'];

  /** Build the matcher from the lines the script itself runs. */
  function matcherFor(rel) {
    const source = read(rel);
    const handle = source.match(/\n\s*(const handle = [^\n]+)/);
    const handleRe = source.match(/\n\s*(const handleRe = [^\n]+)/);
    expect(handle && handleRe, `${rel} builds an exact-handle matcher`).toBeTruthy();
    expect(source).toMatch(/if \(handleRe\.test\(cell\.textContent\)\)/);
    expect(source).not.toMatch(/textContent\.toLowerCase\(\)\.includes\(username/);
    return new Function('username', `${handle[1]}\n${handleRe[1]}\nreturn handleRe;`);
  }

  it.each(COPIES)('%s does not match a longer handle that shares the prefix', (rel) => {
    const re = matcherFor(rel)('john');
    expect(re.test('Johnny Appleseed@johnny')).toBe(false);
    expect(re.test('John Smith@john')).toBe(true);
    expect(re.test('John Smith@JOHN Follows you')).toBe(true);
  });

  it.each(COPIES)('%s accepts a handle written with a leading @', (rel) => {
    const re = matcherFor(rel)('@jo.hn');
    expect(re.test('Jo@jo.hn')).toBe(true);
    expect(re.test('Jo@joxhn')).toBe(false);
  });
});
