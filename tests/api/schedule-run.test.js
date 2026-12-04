// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * POST /api/schedule/:name/run must not answer 200 for a job whose command
 * failed.
 *
 * The handler is taken off the real router and called with a real Scheduler
 * over a temporary XACTIONS_HOME, so the job really spawns the xactions CLI.
 * Only the admin check in front of the route is skipped: it needs a database
 * user and is covered by tests/api/security.test.js.
 *
 * @author nich (@nichxbt)
 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let home;
let previousHome;
let runHandler;
let scheduler;

function respond() {
  const res = { statusCode: 200, body: undefined };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (body) => { res.body = body; return res; };
  return res;
}

beforeAll(async () => {
  previousHome = process.env.XACTIONS_HOME;
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'xactions-schedule-run-'));
  process.env.XACTIONS_HOME = home;
  vi.spyOn(console, 'log').mockImplementation(() => {});

  const { default: router } = await import('../../api/routes/schedule.js');
  const layer = router.stack.find((entry) => entry.route?.path === '/:name/run' && entry.route.methods.post);
  runHandler = layer.route.stack.at(-1).handle;

  const { getScheduler } = await import('../../src/scheduler/scheduler.js');
  scheduler = getScheduler();
  await scheduler.load();
  // maxRetries 0 keeps the failing job from sitting through the retry back-off.
  scheduler.addJob({ name: 'works', cron: '0 9 * * *', command: '--version', maxRetries: 0 });
  scheduler.addJob({ name: 'breaks', cron: '0 9 * * *', command: 'no-such-xactions-command', maxRetries: 0 });
});

afterAll(() => {
  for (const name of ['works', 'breaks']) scheduler.removeJob(name);
  vi.restoreAllMocks();
  if (previousHome === undefined) delete process.env.XACTIONS_HOME;
  else process.env.XACTIONS_HOME = previousHome;
  fs.rmSync(home, { recursive: true, force: true });
});

describe('POST /api/schedule/:name/run', () => {
  it('answers 200 when the command exits 0', async () => {
    const res = respond();
    await runHandler({ params: { name: 'works' } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ status: 'executed', name: 'works' });
  });

  it('answers 500 with the run record when the command fails', async () => {
    const res = respond();
    await runHandler({ params: { name: 'breaks' } }, res);
    expect(res.statusCode).toBe(500);
    expect(res.body.status).toBe('failed');
    expect(res.body.name).toBe('breaks');
    expect(res.body.exitCode).not.toBe(0);
  });

  it('answers 404 for a job that does not exist', async () => {
    const res = respond();
    await runHandler({ params: { name: 'never-added' } }, res);
    expect(res.statusCode).toBe(404);
  });
});
