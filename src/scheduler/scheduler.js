// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * XActions Local Scheduler
 * Cron-based task scheduler with job history and webhook triggers.
 *
 * Kills: Phantombuster (cloud scheduling), Apify (actors + schedules)
 *
 * @author nich (@nichxbt) - https://github.com/nirholas
 * @license Apache-2.0
 */

import cron from 'node-cron';
import { spawn } from 'child_process';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import { isDeepStrictEqual } from 'util';
import { xactionsHome } from '../utils/savedSession.js';
import { EventEmitter } from 'events';

// Resolved per call, not at import, so XACTIONS_HOME set after import (by a
// test, or a CLI flag) is honoured.
const configDir = () => xactionsHome();
const schedulerFile = () => path.join(configDir(), 'scheduler.json');
const historyDir = () => path.join(configDir(), 'scheduler-history');

/**
 * The xactions CLI that jobs run, resolved from this module rather than the
 * working directory: a job must run the installed XActions, not whatever
 * `bin/` happens to sit in the directory the scheduler was started from.
 */
export const CLI_PATH = fileURLToPath(new URL('../cli/index.js', import.meta.url));

/**
 * Split a job's command line into the arguments the xactions CLI receives.
 *
 * Jobs are never run through a shell, so the quoting a shell would have
 * handled is handled here: `search "agent skills" --limit 20` is three
 * arguments after the command, and the quotes do not reach the CLI. A
 * backslash escapes the next character outside single quotes. A leading
 * `xactions` is dropped, because the job already runs the xactions CLI and
 * people paste the command the way they type it in a terminal.
 *
 * @param {string} command
 * @returns {string[]}
 * @throws {Error} When a quote is opened and never closed.
 */
export function splitCommand(command) {
  const words = [];
  let word = '';
  let inWord = false;
  let quote = null;
  const text = String(command ?? '');

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = null;
      else if (ch === '\\' && quote === '"' && i + 1 < text.length) word += text[++i];
      else word += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      inWord = true;
    } else if (ch === '\\' && i + 1 < text.length) {
      word += text[++i];
      inWord = true;
    } else if (/\s/.test(ch)) {
      if (inWord) words.push(word);
      word = '';
      inWord = false;
    } else {
      word += ch;
      inWord = true;
    }
  }
  if (quote) throw new Error(`Unclosed ${quote} in command: ${text}`);
  if (inWord) words.push(word);

  if (words[0] === 'xactions') words.shift();
  return words;
}

/** A job read back from scheduler.json that can be registered as it stands. */
function isLoadableJob(config) {
  return Boolean(
    config
    && typeof config.name === 'string' && config.name
    && typeof config.command === 'string' && config.command.trim()
    && typeof config.cron === 'string' && cron.validate(config.cron),
  );
}

/**
 * Take a task out of node-cron's registry. destroy() removes it; stop() only
 * halts it and leaves the dead entry there, so stop() is the fallback for a
 * node-cron build without destroy().
 */
function destroyTask(task) {
  if (!task) return;
  try { task.destroy(); } catch { try { task.stop(); } catch { /* already stopped */ } }
}

// ============================================================================
// Scheduler Class
// ============================================================================

export class Scheduler extends EventEmitter {
  constructor() {
    super();
    this.jobs = new Map(); // name → { config, cronTask }
    this.running = false;
    fs.mkdirSync(configDir(), { recursive: true });
    fs.mkdirSync(historyDir(), { recursive: true });
  }

  /**
   * Bring the in-memory jobs in line with scheduler.json.
   *
   * The file is shared: the CLI, the MCP server and the API server each hold
   * their own Scheduler and call load() before every operation. So load() is
   * a reconcile, not an append. A job another process removed is dropped here
   * too (otherwise the next _save() would write it back), a job whose saved
   * config is unchanged keeps its live cron task, and one unreadable entry is
   * skipped with a warning instead of hiding every job after it.
   *
   * A missing file means nothing has been saved yet, and a file that does not
   * parse is left alone with the jobs already in memory kept.
   */
  async load() {
    let data;
    try {
      data = JSON.parse(await fsp.readFile(schedulerFile(), 'utf-8'));
    } catch (error) {
      if (error.code !== 'ENOENT') {
        console.warn(`⚠️  Could not read ${schedulerFile()} (${error.message}); keeping the jobs already loaded`);
      }
      return this;
    }

    const saved = [];
    for (const config of Array.isArray(data?.jobs) ? data.jobs : []) {
      if (isLoadableJob(config)) saved.push(config);
      else console.warn(`⚠️  Skipped an unreadable job in ${schedulerFile()}: ${JSON.stringify(config)?.slice(0, 120)}`);
    }

    const savedNames = new Set(saved.map((config) => config.name));
    for (const [name, job] of this.jobs) {
      if (!savedNames.has(name)) {
        destroyTask(job.cronTask);
        this.jobs.delete(name);
      }
    }
    for (const config of saved) {
      const existing = this.jobs.get(config.name);
      if (!existing || !isDeepStrictEqual(existing.config, config)) this._registerJob(config);
    }

    console.log(`📋 Loaded ${this.jobs.size} scheduled jobs`);
    return this;
  }

  /**
   * Add a new scheduled job
   */
  addJob(config) {
    const { name, cron: cronExpr, command, args = [], enabled = true, maxRetries = 2, timeout = 300000, webhookSecret } = config;

    if (!name || !cronExpr || typeof command !== 'string' || !command.trim()) {
      throw new Error('Job requires: name, cron, command');
    }
    // Fails here, at add time, rather than at 9am when the job first runs.
    if (splitCommand(command).length === 0) {
      throw new Error(`Job command "${command}" names no xactions command to run`);
    }
    // The name becomes part of the history file path, so it must be a plain name.
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name) || name.includes('..')) {
      throw new Error(`Invalid job name "${String(name).slice(0, 64)}": use letters, digits, ".", "-" and "_"`);
    }

    if (!cron.validate(cronExpr)) {
      throw new Error(`Invalid cron expression: ${cronExpr}`);
    }

    if (this.jobs.has(name)) {
      throw new Error(`Job "${name}" already exists. Remove it first.`);
    }

    if (webhookSecret !== undefined && (typeof webhookSecret !== 'string' || webhookSecret.length < 16)) {
      throw new Error('webhookSecret must be a string of at least 16 characters');
    }

    const jobConfig = {
      name, cron: cronExpr, command, args, enabled, maxRetries, timeout,
      ...(webhookSecret && { webhookSecret }),
      createdAt: new Date().toISOString(),
    };
    this._registerJob(jobConfig);
    this._save();

    console.log(`✅ Job "${name}" added: ${cronExpr} → ${command}`);
    return jobConfig;
  }

  /**
   * Remove a job
   */
  removeJob(name) {
    const job = this.jobs.get(name);
    if (!job) return { error: `Job "${name}" not found` };

    destroyTask(job.cronTask);
    this.jobs.delete(name);
    this._save();

    console.log(`🗑️  Job "${name}" removed`);
    return { status: 'removed', name };
  }

  /**
   * Enable a job
   */
  enableJob(name) {
    const job = this.jobs.get(name);
    if (!job) return { error: `Job "${name}" not found` };

    job.config.enabled = true;
    if (job.cronTask && this.running) job.cronTask.start();
    this._save();
    return { status: 'enabled', name };
  }

  /**
   * Disable a job
   */
  disableJob(name) {
    const job = this.jobs.get(name);
    if (!job) return { error: `Job "${name}" not found` };

    job.config.enabled = false;
    if (job.cronTask) job.cronTask.stop();
    this._save();
    return { status: 'disabled', name };
  }

  /**
   * Set (or generate) the secret a webhook must present to trigger this job.
   * A job without one cannot be triggered over HTTP at all.
   *
   * @param {string} name
   * @param {string} [secret] at least 16 characters; omitted, a random one is made
   * @returns {{ name: string, webhookSecret: string } | { error: string }}
   */
  setWebhookSecret(name, secret) {
    const job = this.jobs.get(name);
    if (!job) return { error: `Job "${name}" not found` };
    const value = secret ?? crypto.randomBytes(24).toString('base64url');
    if (typeof value !== 'string' || value.length < 16) {
      return { error: 'webhookSecret must be a string of at least 16 characters' };
    }
    job.config.webhookSecret = value;
    this._save();
    return { name, webhookSecret: value };
  }

  /**
   * List all jobs with status
   */
  listJobs() {
    const result = [];
    for (const [name, job] of this.jobs) {
      result.push({
        name,
        cron: job.config.cron,
        command: job.config.command,
        enabled: job.config.enabled,
        lastRun: job.lastRun || null,
        lastStatus: job.lastStatus || null,
        createdAt: job.config.createdAt,
      });
    }
    return result;
  }

  /**
   * Get job run history
   */
  async getJobHistory(name, limit = 10) {
    try {
      const files = (await fsp.readdir(historyDir()))
        .filter(f => f.startsWith(`${name}_`))
        .sort()
        .reverse()
        .slice(0, limit);

      const history = [];
      for (const file of files) {
        try {
          const content = await fsp.readFile(path.join(historyDir(), file), 'utf-8');
          const [meta, ...outputLines] = content.split('\n---OUTPUT---\n');
          const metadata = JSON.parse(meta);
          history.push({ ...metadata, outputPreview: outputLines.join('\n').slice(0, 500) });
        } catch {
          history.push({ file, error: 'Could not parse' });
        }
      }
      return history;
    } catch {
      return [];
    }
  }

  /**
   * Run a job immediately
   */
  async runJobNow(name) {
    const job = this.jobs.get(name);
    if (!job) return { error: `Job "${name}" not found` };

    return await this._executeJob(job);
  }

  /**
   * Start the scheduler daemon
   */
  start() {
    this.running = true;
    for (const [, job] of this.jobs) {
      if (job.config.enabled && job.cronTask) {
        job.cronTask.start();
      }
    }
    console.log('🚀 Scheduler started');
    return { status: 'running', jobs: this.jobs.size };
  }

  /**
   * Stop the scheduler daemon
   */
  stop() {
    this.running = false;
    for (const [, job] of this.jobs) {
      if (job.cronTask) job.cronTask.stop();
    }
    console.log('⏹️  Scheduler stopped');
    return { status: 'stopped' };
  }

  // ── Internal ──

  _registerJob(config) {
    // createTask, not schedule: node-cron 4 starts a scheduled task
    // immediately, and jobs here must stay idle until start() is called.
    const existing = this.jobs.get(config.name);
    destroyTask(existing?.cronTask);

    const task = cron.createTask(config.cron, () => {
      this._executeJob(this.jobs.get(config.name));
    });

    this.jobs.set(config.name, {
      config,
      cronTask: task,
      // Keep run history across load() refreshes so listJobs() keeps
      // reporting lastRun/lastStatus in long-lived processes.
      lastRun: existing?.lastRun ?? null,
      lastStatus: existing?.lastStatus ?? null,
    });

    // load() may re-register a job while the daemon is running — the new
    // task is created idle, so it must be started here or the job stops firing.
    if (this.running && config.enabled !== false) task.start();
  }

  async _executeJob(job) {
    if (!job) return { error: 'Job not found' };

    const { config } = job;
    const startTime = new Date();
    const timestamp = startTime.toISOString().replace(/[:.]/g, '-');

    this.emit('job:start', { name: config.name, startTime: startTime.toISOString() });
    console.log(`▶️  Running job "${config.name}": ${config.command}`);

    let retries = 0;
    let result = null;
    const maxRetries = config.maxRetries ?? 2;

    // _runCommand rejects on a non-zero exit as well as a spawn failure, so a
    // command that fails is retried rather than recorded as done on try one.
    while (retries <= maxRetries) {
      try {
        result = await this._runCommand(config.command, config.args, config.timeout);
        break;
      } catch (error) {
        retries++;
        if (retries <= maxRetries) {
          const delay = this._retryDelay(retries);
          console.log(`⚠️  Job "${config.name}" failed (attempt ${retries}/${maxRetries + 1}), retrying in ${delay / 1000}s...`);
          await new Promise(r => setTimeout(r, delay));
        } else {
          result = {
            exitCode: error.exitCode ?? 1,
            stdout: error.stdout || '',
            stderr: error.stderr || error.message,
            error: true,
          };
        }
      }
    }

    const endTime = new Date();
    const duration = endTime - startTime;

    job.lastRun = startTime.toISOString();
    job.lastStatus = result.error ? 'failed' : 'success';

    // Save history
    const historyFile = path.join(historyDir(), `${config.name}_${timestamp}.log`);
    const metadata = {
      name: config.name,
      command: config.command,
      startTime: startTime.toISOString(),
      endTime: endTime.toISOString(),
      duration: `${duration}ms`,
      exitCode: result.exitCode,
      status: result.error ? 'failed' : 'success',
      retries,
    };
    await fsp.writeFile(historyFile, JSON.stringify(metadata) + '\n---OUTPUT---\n' + (result.stdout || '') + '\n' + (result.stderr || ''));

    if (result.error) {
      this.emit('job:error', { name: config.name, error: result.stderr || 'Unknown error' });
      console.log(`❌ Job "${config.name}" failed after ${retries} retries`);
    } else {
      this.emit('job:complete', { name: config.name, duration });
      console.log(`✅ Job "${config.name}" completed in ${duration}ms`);
    }

    return { ...metadata, outputPreview: (result.stdout || '').slice(0, 500) };
  }

  /** Backoff before retry `n` (1-based). */
  _retryDelay(n) {
    return Math.min(60000, 2000 * Math.pow(2, n));
  }

  /**
   * Run one xactions CLI command. Resolves on exit code 0; rejects otherwise
   * (non-zero exit, killed by the timeout, or failed to spawn) with
   * `exitCode`, `stdout` and `stderr` attached to the error.
   */
  _runCommand(command, args = [], timeout = 300000) {
    return new Promise((resolve, reject) => {
      const fullArgs = splitCommand(command).concat(args);

      // process.execPath, not "node" from PATH, so the job runs under the same
      // Node that runs the scheduler.
      const proc = spawn(process.execPath, [CLI_PATH, ...fullArgs], {
        cwd: process.cwd(),
        env: { ...process.env },
        timeout,
      });

      let stdout = '';
      let stderr = '';

      proc.stdout?.on('data', (data) => { stdout += data.toString(); });
      proc.stderr?.on('data', (data) => { stderr += data.toString(); });

      proc.on('close', (code, signal) => {
        if (code === 0) {
          resolve({ exitCode: 0, stdout, stderr, error: false });
          return;
        }
        const reason = code === null ? `killed by ${signal || 'signal'}` : `exited with code ${code}`;
        const error = new Error(`Command "${command}" ${reason}`);
        error.exitCode = code ?? 1;
        error.stdout = stdout;
        error.stderr = stderr || error.message;
        reject(error);
      });

      proc.on('error', (error) => {
        reject(error);
      });
    });
  }

  _save() {
    const data = { jobs: [] };
    for (const [, job] of this.jobs) {
      data.jobs.push(job.config);
    }
    fs.mkdirSync(configDir(), { recursive: true });
    // Written to a sibling and renamed into place, so another process calling
    // load() never reads a half-written file and drops the jobs it cannot see.
    const tmp = `${schedulerFile()}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, schedulerFile());
  }
}

// ============================================================================
// Singleton
// ============================================================================

let _instance = null;

export function getScheduler() {
  if (!_instance) {
    _instance = new Scheduler();
  }
  return _instance;
}

// ============================================================================
// Job Templates
// ============================================================================

export const JOB_TEMPLATES = [
  { name: 'daily-snapshot', cron: '0 9 * * *', command: 'history:snapshot myaccount', description: 'Daily follower snapshot at 9am' },
  { name: 'hourly-trends', cron: '0 * * * *', command: 'search "from:competitor" --output latest.json', description: 'Hourly trend monitor' },
  { name: 'weekly-cleanup', cron: '0 10 * * 1', command: 'non-followers myaccount --output cleanup.csv', description: 'Weekly non-follower cleanup' },
  { name: 'engagement-check', cron: '0 */6 * * *', command: 'history:snapshot myaccount', description: 'Every 6 hours: engagement check' },
];

// by nichxbt
