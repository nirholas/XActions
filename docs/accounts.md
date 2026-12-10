# Accounts: keep several logins and switch between them

`xactions accounts` stores named logins for X, Bluesky and Mastodon in one local vault, so
a single install can drive several accounts without copying session files around. The
MCP tools `x_accounts_add`, `x_accounts_list`, `x_accounts_remove`, `x_accounts_use` and
`x_accounts_test` do the same from an agent.

It is a session switcher for one person's accounts. To run a family of accounts as a team,
with roles and approval before anything posts, use [`xactions org`](orgs.md).

## Where the credentials live

The vault is the `vault_accounts` table in `accounts.db`, inside `$XACTIONS_HOME` (default
`~/.xactions`). The database and its WAL sidecars are owner-only (mode 0600).

Set a passphrase to encrypt credentials at rest:

```bash
export XACTIONS_VAULT_KEY='a long passphrase'
```

With a key set, each account's credentials are sealed with AES-256-GCM under a key derived
from the passphrase with scrypt and a per-account salt, the same scheme
[`xactions org`](orgs.md) uses for its sessions. If `XACTIONS_VAULT_KEY` is unset,
`XACTIONS_ORG_KEY` is used, so one passphrase can cover both. An encrypted account will not
open without the key, and the wrong key is refused rather than ignored.

Without a key, credentials are stored as plain JSON protected only by the file mode.
`accounts add` says so, and `accounts list` shows an `ENCRYPTED` column. Accounts added
before you set a key stay unencrypted until you add them again with `--replace`.

## CLI

```bash
# X: point at an exported session (cookies.txt, Cookie-Editor JSON,
# Playwright storageState, or "auth_token=...; ct0=...")
xactions accounts add main --platform x --cookies-file ~/Downloads/x-cookies.txt

# Bluesky: an app password, not the account password
echo '{"identifier":"me.bsky.social","password":"xxxx-xxxx-xxxx-xxxx"}' > bsky.json
xactions accounts add me --platform bsky --credentials-file bsky.json

# Mastodon
echo '{"instance":"mastodon.social","accessToken":"..."}' > masto.json
xactions accounts add me --platform masto --credentials-file masto.json

xactions accounts list                 # platform, name, proxy host, encrypted, last used
xactions accounts test main            # one authenticated call; exit 1 when it fails
xactions accounts use main             # make an X account the live session
xactions accounts remove me --platform bsky
```

Prefer `--credentials-file` and `--cookies-file` to the inline flags (`--cookies`,
`--identifier`, `--password`, `--access-token`), so secrets stay out of shell history. When
several sources are given, the first of credentials file, cookies file, inline flags wins.

`add` refuses to overwrite an account that already exists under the same platform and name.
Pass `--replace` to overwrite it. `--proxy <url>` stores a per-account proxy (http, https,
socks5) that `test` uses. Every sub-command takes `--json`.

### What `use` does

`use` works for X accounts only. Bluesky and Mastodon logins are stored and tested, but
nothing reads them as a live session yet. It writes the stored cookies to `cookies.json`
in `~/.xactions` (where the CLI reads the session) and in `$XACTIONS_HOME` when that is a
different directory, and mirrors `auth_token` and `ct0` into `config.json` the way
`xactions login` does.

The session it replaces is first copied to `cookies.json.bak-<time>`, so switching twice in
a row never loses the session you started with. No copy is made when the live session
already is the account you are switching to.

### What `test` checks

| Platform | Call |
|---|---|
| X | the notifications timeline, which needs a logged-in session |
| Bluesky | `com.atproto.server.createSession` against `https://bsky.social`, or the stored `service` |
| Mastodon | `/api/v1/accounts/verify_credentials` on the stored instance |

A failed test reports the reason and leaves the account in place. Only a successful test
updates "last used".

## MCP

| Tool | What it does | Held for approval |
|---|---|---|
| `x_accounts_add` | Store an account. Takes `credentials_file` or `cookies_file` (paths on the machine running the server) or the inline fields, and `replace` | yes |
| `x_accounts_list` | Masked list: platform, name, proxy host, encrypted, timestamps | no |
| `x_accounts_test` | `{ ok, reason }`, never the credentials | no |
| `x_accounts_use` | Make an X account the live session | yes |
| `x_accounts_remove` | Delete an account | yes |

With `XACTIONS_MCP_REQUIRE_APPROVAL=1`, `add`, `use` and `remove` become drafts that a
person releases with `xactions drafts approve <id>`. That matters most over the HTTP
transport (`--http`), where a remote client would otherwise make the server read files at
paths it chooses. None of the five is charged against the daily action cap, because none
of them is an action on X.

No result carries a stored secret, and an error about a credentials file never quotes the
file.

## Library

```js
import { createAccountVault } from 'xactions/src/vault/accountVault.js';

const vault = createAccountVault();          // $XACTIONS_HOME/accounts.db
try {
  await vault.add({ platform: 'x', name: 'main', credentials: { cookies: 'auth_token=...; ct0=...' } });
  console.log(await vault.list());
  console.log(await vault.test({ name: 'main' }));
} finally {
  vault.close();
}
```

Every rejection is an `AccountVaultError`.
