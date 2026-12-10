// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * @author nich (@nichxbt) - https://github.com/nirholas
 *
 * Regression: `xactions schedule add` and `x_schedule_add` used to pass
 * `action:` to Scheduler.addJob, which requires `command:` — every add threw
 * and nothing persisted. These tests exercise both adapters end-to-end and
 * assert the job lands in ~/.xactions/scheduler.json with `command` set.
 *
 * Isolation: scheduler.js computes CONFIG_DIR from os.homedir() at module
 * load, so HOME must point at a temp dir BEFORE the first dynamic import.
 */

import { describe, it, beforeAll, afterAll } from 'vitest';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const CLI = path.resolve('src/cli/index.js');

let tmpHome;
let originalHome;

function schedulerFile() {
  return path.join(tmpHome, '.xactions', 'scheduler.json');
}
function savedJobs() {
  const data = JSON.parse(fs.readFileSync(schedulerFile(), 'utf-8'));
  return data.jobs;
}

beforeAll(() => {
  originalHome = process.env.HOME;
  tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'xactions-sched-'));
  process.env.HOME = tmpHome;
});

afterAll(() => {
  process.env.HOME = originalHome;
  fs.rmSync(tmpHome, { recursive: true, force: true });
});

describe('xactions schedule add (CLI)', () => {
  it('persists a job with the -c command', () => {
    execFileSync(
      process.execPath,
      [CLI, 'schedule', 'add', 'cli-cmd', '0 9 * * *', '-c', 'echo hi'],
      { env: { ...process.env, HOME: tmpHome } }
    );
    const jobs = savedJobs();
    const job = jobs.find((j) => j.name === 'cli-cmd');
    assert.ok(job, 'job must be persisted to scheduler.json');
    assert.equal(job.command, 'echo hi');
  });

  // The old default (echo "Job: <name>") was not an xactions command, so a
  // job added without -c was saved and then failed every time cron fired it.
  it.each([
    ['no --command', []],
    ['a blank --command', ['--command', '   ']],
  ])('refuses a job with %s and saves nothing', (_label, options) => {
    assert.throws(
      () => execFileSync(
        process.execPath,
        [CLI, 'schedule', 'add', 'cli-no-command', '0 10 * * *', ...options],
        { env: { ...process.env, HOME: tmpHome }, stdio: 'pipe' },
      ),
      (error) => error.status === 1 && /--command is required/.test(error.stderr.toString()),
    );
    assert.ok(!savedJobs().some((j) => j.name === 'cli-no-command'));
  });

  it('keeps the earlier job when a second one is added', () => {
    execFileSync(
      process.execPath,
      [CLI, 'schedule', 'add', 'cli-second', '0 10 * * *', '--command', 'xactions --version'],
      { env: { ...process.env, HOME: tmpHome } }
    );
    const job = savedJobs().find((j) => j.name === 'cli-second');
    assert.ok(job);
    assert.equal(job.command, 'xactions --version');
    // Regression: without load() before add, each add overwrote scheduler.json
    // with only the newest job — the earlier one vanished from disk.
    assert.ok(
      savedJobs().some((j) => j.name === 'cli-cmd'),
      'earlier job must still be persisted — add must not clobber the file'
    );
  });

  it('schedule list shows the added jobs', () => {
    const out = execFileSync(process.execPath, [CLI, 'schedule', 'list'], {
      env: { ...process.env, HOME: tmpHome },
      encoding: 'utf-8',
    });
    assert.match(out, /cli-cmd/);
    assert.match(out, /cli-second/);
  });

  it('runs a command written the way it is typed in a terminal', () => {
    // docs/cli-reference.md shows -c "xactions followers ...". The job runs the
    // xactions CLI already, so the leading word used to reach it as an unknown
    // command and the documented example failed.
    const out = execFileSync(process.execPath, [CLI, 'schedule', 'run', 'cli-second'], {
      env: { ...process.env, HOME: tmpHome },
      encoding: 'utf-8',
    });
    assert.match(out, /Job "cli-second" executed/);
  });
});

describe('Scheduler.load() with another process writing the same file', () => {
  it('drops a job removed elsewhere, picks up one added elsewhere, and leaves unchanged tasks alone', async () => {
    const { Scheduler } = await import('../../src/scheduler/scheduler.js');
    const mine = await new Scheduler().load();
    mine.addJob({ name: 'removed-elsewhere', cron: '0 9 * * *', command: 'doctor' });

    const other = await new Scheduler().load();
    const untouchedTask = other.jobs.get('cli-second').cronTask;
    assert.ok(other.jobs.has('removed-elsewhere'));

    mine.removeJob('removed-elsewhere');
    mine.addJob({ name: 'added-elsewhere', cron: '0 9 * * *', command: 'doctor' });
    const onDisk = fs.readFileSync(schedulerFile(), 'utf8');

    await other.load();
    assert.equal(other.jobs.has('removed-elsewhere'), false, 'a job removed by another process must not survive load()');
    assert.ok(other.jobs.has('added-elsewhere'));
    assert.equal(other.jobs.get('cli-second').cronTask, untouchedTask, 'an unchanged job keeps its live cron task');
    assert.equal(fs.readFileSync(schedulerFile(), 'utf8'), onDisk, 'load() only reads');

    // The bug: this save used to write the removed job back to disk.
    other.addJob({ name: 'after-reload', cron: '0 9 * * *', command: 'doctor' });
    assert.ok(!savedJobs().some((j) => j.name === 'removed-elsewhere'));
    other.removeJob('added-elsewhere');
    other.removeJob('after-reload');
  });

  it('skips one unreadable entry and still loads the jobs after it', async () => {
    const { Scheduler } = await import('../../src/scheduler/scheduler.js');
    const before = savedJobs();
    const good = { name: 'after-the-bad-one', cron: '0 9 * * *', command: 'doctor', args: [], enabled: true };
    fs.writeFileSync(schedulerFile(), JSON.stringify({
      jobs: [...before, { name: 'bad-cron', cron: 'not a cron', command: 'doctor' }, null, good],
    }));

    const scheduler = await new Scheduler().load();
    assert.equal(scheduler.jobs.has('bad-cron'), false);
    // Before, the invalid entry threw inside load() and every job after it
    // was silently left out, then erased from disk by the next save.
    assert.ok(scheduler.jobs.has('after-the-bad-one'));
    for (const job of before) assert.ok(scheduler.jobs.has(job.name));
    scheduler.removeJob('after-the-bad-one');
  });
});

describe('x_schedule_add (MCP)', () => {
  it('persists a job with command mapped from args.action', async () => {
    const { executeTool } = await import('../../src/mcp/server.js');
    const result = await executeTool('x_schedule_add', {
      name: 'mcp-cmd',
      cron: '0 8 * * *',
      action: 'echo mcp',
    });
    assert.equal(result.status, 'scheduled');
    const job = savedJobs().find((j) => j.name === 'mcp-cmd');
    assert.ok(job, 'job must be persisted to scheduler.json');
    assert.equal(job.command, 'echo mcp');
  });

  it('persists a job given as command, the name the CLI and REST route use', async () => {
    const { executeTool } = await import('../../src/mcp/server.js');
    const result = await executeTool('x_schedule_add', {
      name: 'mcp-command',
      cron: '0 7 * * *',
      command: 'followers nichxbt --limit 100',
    });
    assert.equal(result.command, 'followers nichxbt --limit 100');
    const job = savedJobs().find((j) => j.name === 'mcp-command');
    assert.ok(job);
    assert.equal(job.command, 'followers nichxbt --limit 100');
  });

  it('refuses a job with no command instead of scheduling its name as one', async () => {
    const { executeTool } = await import('../../src/mcp/server.js');
    await assert.rejects(
      executeTool('x_schedule_add', { name: 'mcp-no-command', cron: '0 7 * * *' }),
      /needs `command`/,
    );
    assert.ok(!savedJobs().some((j) => j.name === 'mcp-no-command'));
  });

  it('x_schedule_list returns the persisted jobs', async () => {
    const { executeTool } = await import('../../src/mcp/server.js');
    const jobs = await executeTool('x_schedule_list', {});
    const names = jobs.map((j) => j.name);
    assert.ok(names.includes('mcp-cmd'));
    assert.ok(names.includes('mcp-command'));
  });
});

describe('x_schedule_remove (MCP)', () => {
  it('removes a job that exists', async () => {
    const { executeTool } = await import('../../src/mcp/server.js');
    const result = await executeTool('x_schedule_remove', { name: 'mcp-command' });
    assert.equal(result.status, 'removed');
    assert.ok(!savedJobs().some((j) => j.name === 'mcp-command'));
  });

  it('fails the call for a job that does not exist', async () => {
    // removeJob answers { error } for a missing job. Returned as a normal
    // result, an agent read it as a successful removal.
    const { executeTool } = await import('../../src/mcp/server.js');
    await assert.rejects(
      executeTool('x_schedule_remove', { name: 'never-added' }),
      /Job "never-added" not found/,
    );
  });
});
