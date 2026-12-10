# Deploy the XActions backend to Floo

[Floo](https://getfloo.com) runs production web apps for agents: hosting,
managed Postgres, sign-in, scheduled jobs, file storage, secrets, and logs,
all managed through its MCP server and API. That makes it a fit for the
XActions API (`api/server.js`), which needs Node, PostgreSQL, and a
`JWT_SECRET`: Floo provides the hosting and the Postgres, and the deploy is
driven by your agent instead of a platform config file in this repo.

> Account actions (follow / unfollow / like / reply / post) do **not** run
> here. They run in the [browser extension](https://xactions.app/extension).
> This backend is reads, analytics, accounts, and billing only, the same
> split as the Google Cloud Run deploy in `deploy/gcp/`.

## Connect your agent to Floo

Add the Floo MCP server to your agent's MCP configuration. It is a remote
Streamable HTTP server; authenticate with OAuth, or with a Floo API key as a
bearer token:

```json
{
  "mcpServers": {
    "floo": {
      "url": "https://api.getfloo.com/mcp",
      "headers": {
        "Authorization": "Bearer ${FLOO_KEY}"
      }
    }
  }
}
```

Set `FLOO_KEY` to your Floo API key in the environment your agent runs in.
Setup details: https://getfloo.com/docs/guides/mcp

## Deploy

With the Floo MCP server connected, ask your agent to:

1. Create a Floo app for the XActions API from this repository, running
   `api/server.js` (the repo `Dockerfile` and `start.sh` describe the
   runtime: Node 22, migrations on boot when `DATABASE_URL` is set, health
   check at `/api/health`, port `3001`).
2. Provision a managed Postgres database for the app and set its connection
   string as `DATABASE_URL`.
3. Set the environment variables below as app secrets/env.
4. Deploy, then check `GET /api/health` on the app URL and read the deploy
   logs if it does not come up.

| Variable | Required | Notes |
|---|---|---|
| `DATABASE_URL` | Yes | The Floo managed Postgres connection string |
| `JWT_SECRET` | Yes | `openssl rand -hex 32`. The API refuses to boot in production without one |
| `SESSION_SECRET` | Yes | `openssl rand -hex 32`. Encrypts saved X sessions; changing it makes them unreadable |
| `NODE_ENV` | Yes | `production` |
| `PORT` | No | API port, default `3001` |
| `FRONTEND_URL` | No | CORS origin for the dashboard |
| `REDIS_URL` | For jobs | See below |

## Redis is external

Floo does not provide Redis. The Bull job queue (`api/services/jobQueue.js`)
needs one for background jobs, so point `REDIS_URL` (or
`REDIS_HOST` / `REDIS_PORT`) at an external Redis, for example a free
Upstash instance, the same arrangement the Render blueprint documents. The
API itself boots and serves reads without it; queued jobs are what wait.

## After it's live

```bash
curl -s https://your-xactions-app.example.com/api/health
# {"status":"ok","service":"xactions-api","timestamp":"..."}
```

To put the static site in front of it, deploy the site to Cloudflare as
usual and set the Worker's `API_ORIGIN` to the Floo app URL (see
[docs/deployment.md](../../docs/deployment.md)).
