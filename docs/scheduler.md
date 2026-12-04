# ⏰ Scheduler & Webhook Triggers

> Cron-based task scheduling with job history, retries, templates, and external webhook triggers. Competes with **Hypefury**, **Buffer**, and **Zapier**.

---

## Overview

The XActions Scheduler lets you automate recurring tasks with:

- **Cron scheduling** — standard cron syntax for any interval
- **Job templates** — pre-built templates for common tasks
- **Retry logic** — configurable max retries with timeout
- **Job history** — timestamped run logs
- **Webhook triggers** — HTTP endpoints to trigger jobs externally
- **Event system** — `job:start`, `job:complete`, `job:error` events

Available via: **CLI**, **MCP tools**, **API**, and **Node.js library**.

---

## Quick Start

### CLI

```bash
# Save the follower list every day at 9 AM
xactions schedule add daily-followers "0 9 * * *" -c "followers nichxbt --limit 100 --output followers.json"

# Search a topic every hour
xactions schedule add hourly-search "0 * * * *" -c 'search "agent skills" --limit 20 --output latest.json'

# List all jobs
xactions schedule list

# Run a job immediately
xactions schedule run daily-followers

# Remove a job
xactions schedule remove daily-followers
```

`-c` is required and takes an xactions command line, with or without the
leading `xactions`. Quoted arguments stay whole. A job never runs through a
shell, so pipes and redirects are not available.

### MCP (AI Agents)

```
Tool: x_schedule_add
Args: { "name": "daily-followers", "cron": "0 9 * * *", "command": "followers nichxbt --limit 100 --output followers.json" }

Tool: x_schedule_list
Args: {}

Tool: x_schedule_remove
Args: { "name": "daily-followers" }
```

### Node.js

```javascript
import { getScheduler, JOB_TEMPLATES } from 'xactions/src/scheduler/scheduler.js';

const scheduler = getScheduler();
await scheduler.load();

// Add a job
scheduler.addJob({
  name: 'daily-followers',
  cron: '0 9 * * *',       // Every day at 9 AM
  command: 'followers nichxbt --limit 100',
  args: ['--output', 'followers.json'],   // appended to the command
  enabled: true,
  maxRetries: 2,
  timeout: 300000           // 5 minute timeout
});

// Start the scheduler
scheduler.start();

// Listen for events
scheduler.on('job:complete', ({ name, result, duration }) => {
  console.log(`${name} completed in ${duration}ms`);
});

scheduler.on('job:error', ({ name, error }) => {
  console.error(`${name} failed: ${error}`);
});

// Run a job immediately
await scheduler.runJobNow('daily-followers');

// View history
const history = await scheduler.getJobHistory('daily-followers', 10);

// Stop
scheduler.stop();
```

### API

```bash
# List jobs
GET /api/schedule

# Add a job
POST /api/schedule
{ "name": "daily-followers", "cron": "0 9 * * *", "command": "followers nichxbt --limit 100 --output followers.json" }

# Run immediately: 200 when the command exits 0, 500 with the run record when it fails
POST /api/schedule/daily-followers/run

# Remove a job
DELETE /api/schedule/daily-followers
```

---

## Architecture

```
src/scheduler/
├── scheduler.js       → Cron engine (node-cron) + job persistence
└── webhookTrigger.js  → Express webhook routes

api/routes/schedule.js → REST API endpoints
dashboard/calendar.html → Visual calendar UI
```

### Data Storage

- **Jobs:** `~/.xactions/scheduler.json`
- **History:** `~/.xactions/scheduler-history/{jobName}_{timestamp}.log`

---

## Cron Syntax

```
┌───────────── minute (0-59)
│ ┌────────────── hour (0-23)
│ │ ┌─────────────── day of month (1-31)
│ │ │ ┌──────────────── month (1-12)
│ │ │ │ ┌───────────────── day of week (0-7, 0/7 = Sun)
│ │ │ │ │
* * * * *
```

| Expression | Schedule |
|---|---|
| `0 9 * * *` | Every day at 9:00 AM |
| `*/30 * * * *` | Every 30 minutes |
| `0 */6 * * *` | Every 6 hours |
| `0 9 * * 1` | Every Monday at 9 AM |
| `0 9,14,19 * * *` | Three times daily (9 AM, 2 PM, 7 PM) |

---

## Job Templates

Pre-built templates available via `JOB_TEMPLATES`:

| Template | Cron | Description |
|---|---|---|
| `daily-snapshot` | `0 9 * * *` | Daily account metrics snapshot |
| `hourly-trends` | `0 * * * *` | Hourly trending topic check |
| `weekly-cleanup` | `0 3 * * 0` | Weekly non-follower cleanup |
| `engagement-check` | `*/30 * * * *` | Check engagement every 30 min |

---

## Webhook Triggers

External services (Zapier, n8n, IFTTT) can trigger scheduler jobs via HTTP,
once the routes are mounted with `mountWebhookRoutes(app)` from
`src/scheduler/webhookTrigger.js`. Every route needs a secret, sent in the
`X-Webhook-Secret` header (or `Authorization: Bearer <secret>`).

### Trigger a Job

A job is triggerable only once it has a secret: `scheduler.setWebhookSecret('daily-snapshot')`
generates one (or pass `webhookSecret`, at least 16 characters, to `addJob`).
A job without one answers 403.

```bash
POST /api/webhooks/trigger/daily-snapshot
Content-Type: application/json
X-Webhook-Secret: <the job's secret>

{
  "data": { "username": "nichxbt" }
}
```

`?secret=` in the query string is still read for old callers, but query
strings end up in proxy and access logs. Send the header.

### Generic Data Ingestion

Emits `webhook:received` on the scheduler. Needs the ingest secret, set with
`XACTIONS_SCHEDULER_INGEST_SECRET` (or `mountWebhookRoutes(app, { ingestSecret })`),
at least 16 characters; with none set the route answers 403.

```bash
POST /api/webhooks/ingest
Content-Type: application/json
X-Webhook-Secret: <the ingest secret>

{
  "source": "zapier",
  "event": "new_follower",
  "data": { "username": "newuser123" }
}
```

There is no route that lists jobs: `GET /api/webhooks` answered every job's
name to anyone who asked, and was removed.

---

## Function Reference

### Scheduler Class

| Method | Description |
|---|---|
| `load()` | Reconcile the jobs in memory with `scheduler.json`: adds, updates and drops to match the file |
| `addJob(config)` | Add a new cron job |
| `removeJob(name)` | Remove a job |
| `enableJob(name)` | Enable a disabled job |
| `disableJob(name)` | Disable a job |
| `listJobs()` | List all jobs with status |
| `getJobHistory(name, limit?)` | Get run history |
| `runJobNow(name)` | Execute immediately |
| `start()` | Start the scheduler daemon |
| `stop()` | Stop all scheduled jobs |

### Events

| Event | Payload | When |
|---|---|---|
| `job:start` | `{ name }` | Job begins execution |
| `job:complete` | `{ name, result, duration }` | Job succeeds |
| `job:error` | `{ name, error }` | Job fails |
| `webhook:received` | `{ source, event, data, receivedAt }` | Webhook data received |

---

## MCP Tools

| Tool | Input | Description |
|---|---|---|
| `x_schedule_add` | `name`, `cron`, `command` | Add a scheduled job |
| `x_schedule_list` | — | List all jobs |
| `x_schedule_remove` | `name` | Remove a job |
