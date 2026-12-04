# Task Scheduling

Cron-based local task scheduler for automating XActions operations on a recurring basis. Replaces cloud scheduling services like Phantombuster or Apify schedules.

## Architecture

```
src/scheduler/
├── scheduler.js       # Cron job manager with history and retries
└── webhookTrigger.js  # Webhook-triggered job execution
```

**Storage:** `~/.xactions/scheduler.json` (job definitions), `~/.xactions/scheduler-history/` (execution logs).

## Quick Start

### Node.js

```javascript
import { Scheduler } from 'xactions/src/scheduler/scheduler.js';

const scheduler = new Scheduler();
await scheduler.load();  // Bring memory in line with scheduler.json

// Add a job. `command` is an xactions CLI command line, not a shell command.
scheduler.addJob({
  name: 'daily-unfollow-check',
  cron: '0 9 * * *',           // Every day at 9am
  command: 'non-followers nichxbt --limit 500 --output non-followers.json',
  enabled: true,
  maxRetries: 3,
  timeout: 60000               // 60s timeout
});

// List jobs
const jobs = scheduler.listJobs();

// Run a job now, without waiting for cron
const run = await scheduler.runJobNow('daily-unfollow-check');
if (run.status === 'failed') console.error(`exit code ${run.exitCode}`);

// The last ten runs
const history = await scheduler.getJobHistory('daily-unfollow-check', 10);

// Remove a job
scheduler.removeJob('daily-unfollow-check');
```

### CLI

```bash
xactions schedule add daily-check "0 9 * * *" -c "non-followers nichxbt --limit 500 --output non-followers.json"
xactions schedule list
xactions schedule run daily-check
xactions schedule remove daily-check
```

`-c` is required. It takes the command the way you would type it in a terminal,
with or without the leading `xactions`, and quoted arguments stay whole:
`-c 'search "agent skills" --limit 20'`. A job never runs through a shell, so
pipes, redirects and other programs are not available.

## REST API

All routes prefixed with `/api/schedule`. They need an admin session.

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/schedule` | List all scheduled jobs |
| POST | `/api/schedule` | Add a new job (requires `name`, `cron` and `command`) |
| DELETE | `/api/schedule/:name` | Remove a job by name (404 when there is none) |
| POST | `/api/schedule/:name/run` | Run a job now: 200 when its command exits 0, 500 with the run record when it fails, 404 when there is no such job |

### Add a scheduled job

```bash
curl -X POST http://localhost:3001/api/schedule \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "follower-snapshot",
    "cron": "0 */6 * * *",
    "command": "followers nichxbt --limit 100 --output followers.json"
  }'
```

## Job Configuration

| Field | Required | Description |
|-------|----------|-------------|
| `name` | Yes | Unique job identifier: letters, digits, `.`, `-` and `_` |
| `cron` | Yes | Cron expression (e.g., `0 9 * * *`) |
| `command` | Yes | The xactions command line to run |
| `args` | No | Array of extra arguments appended to the command |
| `enabled` | No | Whether the job is active (default: `true`) |
| `maxRetries` | No | Retries after a failed run (default: `2`) |
| `timeout` | No | Execution timeout in ms (default: `300000`) |
| `webhookSecret` | No | At least 16 characters; lets a webhook trigger the job |

## Several processes, one file

The CLI, the MCP server and the API server each read and write
`scheduler.json`. Every operation starts with `load()`, which reconciles
memory with the file: a job another process removed is dropped, a job another
process added appears, and a job whose saved config is unchanged keeps its
running cron task. An entry that cannot be read (an invalid cron expression,
a missing command) is skipped with a warning and the rest still load.

## Cron Expression Reference

```
┌───── minute (0-59)
│ ┌───── hour (0-23)
│ │ ┌───── day of month (1-31)
│ │ │ ┌───── month (1-12)
│ │ │ │ ┌───── day of week (0-7, 0 and 7 = Sunday)
│ │ │ │ │
* * * * *
```

| Expression | Schedule |
|------------|----------|
| `0 9 * * *` | Daily at 9:00 AM |
| `0 */6 * * *` | Every 6 hours |
| `*/30 * * * *` | Every 30 minutes |
| `0 9 * * 1-5` | Weekdays at 9:00 AM |
| `0 0 1 * *` | First day of every month |

## Execution History

Each run writes one file, `~/.xactions/scheduler-history/<name>_<timestamp>.log`:
a JSON line, a `---OUTPUT---` separator, then the command's stdout and stderr.
`getJobHistory(name, limit)` returns the JSON lines, newest first, each with an
`outputPreview`:

```javascript
{
  name: "daily-unfollow-check",
  command: "non-followers nichxbt --limit 500 --output non-followers.json",
  startTime: "2026-02-25T09:00:00.000Z",
  endTime: "2026-02-25T09:00:15.000Z",
  duration: "15000ms",
  exitCode: 0,
  status: "success",   // success | failed
  retries: 0,
  outputPreview: "..."
}
```

## Webhook Triggers

A job can also be triggered by an HTTP request once the routes are mounted
with `mountWebhookRoutes(app)` from `src/scheduler/webhookTrigger.js` and the
job has a secret. See [scheduler.md](scheduler.md#webhook-triggers).
