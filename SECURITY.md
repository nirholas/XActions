# Security Policy

## Reporting a vulnerability

Do **not** open a public issue. Open a [private security advisory](https://github.com/nirholas/XActions/security/advisories/new)
on GitHub, or contact [@nichxbt](https://x.com/nichxbt) directly.

Include what you did, what happened, and what you expected. Give a reasonable window
for a fix before disclosing. Security reports are answered ahead of everything else.

## Supported versions

| Version | Supported |
|---------|-----------|
| 3.5.x   | Yes |
| < 3.5   | No. Upgrade; releases are frequent and free. |

## What this project does with your credentials

XActions acts as you, on your machine, with your own X session. That has consequences
worth stating plainly:

- **Your session cookies are a live login.** Anyone who can read
  `~/.xactions/cookies.json` can post as you. XActions writes credential files
  owner-only (`0600`, inside a `0700` directory) and `.gitignore` refuses to track
  them. Treat that file like an SSH key: do not paste it into an issue, do not commit
  it, do not sync it to a shared drive.
- **Nothing is sent anywhere.** Reads and writes go to x.com directly. There is no
  telemetry, no analytics beacon, and no server of ours in the path. The one exception
  is a feature you configure yourself, such as an LLM provider for generated replies,
  which sends only what you asked it to send.
- **The hosted API is separate and optional.** Nothing you run locally requires it.
- **Signing keys have no defaults.** The API refuses to boot in production without
  `JWT_SECRET`. It used to fall back to a constant published in this repository, which
  meant anyone could forge a token; that fallback is gone.

If you run the API server yourself, generate a real secret, and keep the plugin
installer and webhook endpoints off the public internet unless you have reviewed them:

```bash
openssl rand -hex 32
```

## Where this project stands with X

XActions reads x.com through the same internal endpoints the website uses,
authenticated as you. In August 2026, X sent cease-and-desist letters over third-party
front ends built on that surface. Our position, so nobody has to guess:

- **XActions runs on your machine, with your session, at your direction.** It is a
  client, not a service. We do not operate a scraping service, we do not resell X data,
  and we never hold anyone else's session.
- **We will not build a hosted service that scrapes X on other people's behalf.** It is
  on the "deliberately not building" list in [ROADMAP.md](ROADMAP.md).
- **If X wants something changed, we want to hear from them.** Contact
  [@nichxbt](https://x.com/nichxbt) and we will engage in good faith.

### The risk you are taking on

X's rules prohibit automated following, liking, retweeting, and unsolicited automated
DMs. Enforcement escalates from a temporary write block to permanent suspension. That
risk is real, and it is yours:

- Use a dedicated account for anything experimental.
- Keep the pacing defaults. Every bulk action jitters its delays, rests periodically,
  and backs off when X pushes back. Removing that to go faster is how accounts get
  restricted, which is why the fastest preset is labelled as risky where it is offered.
- Prefer reads. Reading public data is a materially different risk from writing.
- Automated DM campaigns are not supported here and will not be. Reading and exporting
  your own conversations is a different thing, and that is supported.

XActions is provided for research and personal use, with no warranty. You are
responsible for what you run, and for the terms of any service you point it at.

## Anti-bot reality

X uses Cloudflare Turnstile at login, rate-limits by account and by IP, blocks
datacenter address ranges, and binds tokens to a client fingerprint.
`puppeteer-extra-plugin-stealth` helps and is not sufficient on its own in 2026. If you
are being challenged constantly, the answer is usually a residential IP and slower
pacing, not more retries.

<!-- pq-crypto:start -->
## Cryptography and post-quantum readiness

Reviewed 2026-12-10 against NIST FIPS 203 (ML-KEM), FIPS 204 (ML-DSA) and FIPS 205 (SLH-DSA), NIST IR 8547 and NSA CNSA 2.0.

| Area | What this repository uses | Quantum status |
|---|---|---|
| Transport (Node.js) | TLS comes from the OpenSSL bundled with Node. `engines.node` is `^22.20.0 \|\| >=24.5.0`. The production `Dockerfile` and `deploy/docker/cli.Dockerfile` use `node:22-trixie-slim`, the `xspace-agents` images use `node:24-trixie-slim`. Debian 13 ships OpenSSL 3.5 for the system tools and Chromium; the `node:*-slim` tags still point at Debian 12 (OpenSSL 3.0). | Node 22.20+ and 24.5+ bundle OpenSSL 3.5, which offers the hybrid X25519MLKEM768 key exchange (X25519 plus ML-KEM-768, FIPS 203) by default. Node 18 and 20 are end of life and bundle OpenSSL 3.0, which cannot negotiate it. |
| Transport (Python) | The `xeepy` package (`python/xeepy`) uses Python's `ssl` module and the OpenSSL it was built against. `requires-python` is 3.10 or later. | X25519MLKEM768 needs OpenSSL 3.5 or later: Debian trixie (the current `python:*-slim` base) or Alpine 3.22+. Bookworm-based images ship OpenSSL 3.0 and cannot negotiate it. |
| TLS verification | No code path disables certificate verification (`rejectUnauthorized`, `verify=False` and similar do not appear outside documentation text). | Certificate chains are checked against the system trust store. |
| API session tokens | `jsonwebtoken` HS256 with `JWT_SECRET`, through `api/utils/sessionToken.js` and `api/utils/secrets.js`. The server refuses to start in production without the secret or with the `.env.example` placeholder, and warns when it is shorter than 32 characters (`openssl rand -hex 32` gives 256 bits). `jsonwebtoken` verifies with the HMAC family only, so `alg: none` is rejected. | Symmetric, so unaffected by quantum attacks beyond Grover's square-root speedup. A 256-bit secret keeps its margin. |
| Stored credentials | Session cookies saved by the API are encrypted with AES-256-GCM (`api/routes/session-auth.js`, key from scrypt over `COOKIE_ENCRYPTION_KEY`, and `api/utils/security.js`, which now writes `gcm:<iv>:<tag>:<ciphertext>` with a random 12-byte IV). `api/utils/security.js` still reads the earlier AES-256-CBC format so stored values open. Monitor sessions are sealed with AES-256-GCM too. Passwords are hashed with bcrypt. | AES-256 keeps a 128-bit post-quantum margin. |
| Random values | Nonces, session ids, instance ids and the Python `random_string` helper use `crypto.randomBytes`, `crypto.randomUUID` or `secrets`. `Math.random` and Python `random` remain only for human-like pacing, jitter and sampling in the browser automation, which is not secret. | CSPRNG output is not affected by quantum attacks. |
| Webhook and API signatures | HMAC-SHA-256 for webhooks (`api/routes/webhooks.js`, `api/services/payment-webhooks.js`). OAuth 1.0a request signing in `src/xapi/oauth1.js` uses HMAC-SHA1 because the X API mandates it. | HMAC-SHA-256 is unaffected. HMAC-SHA1 is a protocol requirement of the third party and is used as a MAC, not for collision resistance. |
| Local cookie import | `src/client/auth/cookieImport.js` decrypts Chrome's own cookie store with AES-128-CBC, the format Chrome writes. | Read path for a third-party format, not a choice made by this repository. |
| Short labels | `python/xeepy/core/utils.py` `hash_string` is a truncated MD5 label, kept so labels callers already stored do not change. It is flagged `usedforsecurity=False` and not used for authentication. | Not a security use. |
| Solana keys | Solana signing appears in the documentation and article generators only. The application code holds no Solana private key. | Quantum-vulnerable (Ed25519). NIST IR 8547 deprecates EdDSA after 2030 and disallows it after 2035. Account keys can only move to a post-quantum scheme through a Solana protocol change. |
| EVM keys | The MCP server's x402 client signs payments with a secp256k1 key supplied by the operator in `X402_PRIVATE_KEY` (viem), and SIWE sign-in verifies wallet signatures. The repository generates, logs and stores no private key. | Quantum-vulnerable (ECDSA) on the IR 8547 dates. Only an Ethereum protocol change can move account keys. |
| Application signatures | The only asymmetric signatures are ones this repository verifies or produces for a third party: SIWE and wallet signatures, and ES256 JWTs for a payment provider's API shown in the article generator. The repository owns no signature scheme with both ends, so there is nothing to co-sign. | Quantum-vulnerable (ECDSA). The migration target is ML-DSA (FIPS 204), added beside the classical signature first once a counterpart supports it. |

Dates that apply: NIST IR 8547 (final, October 2026) deprecates quantum-vulnerable signatures and key establishment (RSA, ECDSA, EdDSA, ECDH) after 2030 and disallows them after 2035, and disallows 112-bit symmetric ciphers in 2030. CNSA 2.0 requires quantum-resistant algorithms in new US National Security System acquisitions from 2027-01-01. AES-256 and SHA-256 or stronger keep their security margin against quantum search.

Report a weakness in this section the same way as any other vulnerability. To re-run the scan, run [`scripts/pq-scan.mjs`](https://github.com/nirholas/three.ws/blob/main/scripts/pq-scan.mjs) from a checkout of [nirholas/three.ws](https://github.com/nirholas/three.ws) with Node, passing the path to this repository.
<!-- pq-crypto:end -->
