// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * Tests: the GitHub Actions workflows keep their supply-chain guards.
 *
 * - Every job runs with an explicit token scope, set at the workflow or the
 *   job level. Without one the token gets the repository default, which can be
 *   write access to everything, for a job that only needs to read.
 * - Every action from outside the `actions/` and `github/` organisations is
 *   pinned to a full commit SHA. A tag can be moved to new code by whoever
 *   controls the action's repository; a SHA cannot.
 *
 * @author nich (@nichxbt)
 * @license Apache-2.0
 */

import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { load as loadYaml } from 'js-yaml';

const DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '.github', 'workflows');
const workflows = readdirSync(DIR)
  .filter((f) => /\.ya?ml$/.test(f))
  .map((f) => ({ file: f, doc: loadYaml(readFileSync(join(DIR, f), 'utf8')) }));

/** Every `uses:` value in a workflow, from job-level reusable workflows and steps. */
function usesOf(doc) {
  const out = [];
  for (const job of Object.values(doc.jobs || {})) {
    if (job.uses) out.push(job.uses);
    for (const step of job.steps || []) if (step.uses) out.push(step.uses);
  }
  return out;
}

describe('GitHub Actions workflows', () => {
  it('found the workflows', () => {
    expect(workflows.length).toBeGreaterThan(0);
  });

  it.each(workflows.map((w) => [w.file, w.doc]))('%s scopes its token for every job', (file, doc) => {
    if (doc.permissions !== undefined) return;
    for (const [name, job] of Object.entries(doc.jobs || {})) {
      expect(job.permissions, `${file}: job "${name}" has no permissions and the workflow sets none`).toBeDefined();
    }
  });

  it.each(workflows.map((w) => [w.file, w.doc]))('%s pins third-party actions to a commit', (file, doc) => {
    for (const ref of usesOf(doc)) {
      if (ref.startsWith('./') || ref.startsWith('docker://')) continue;
      const [action, version = ''] = ref.split('@');
      if (/^(actions|github)\//.test(action)) continue;
      expect(version, `${file}: ${ref} is not pinned to a 40-character commit SHA`).toMatch(/^[0-9a-f]{40}$/);
    }
  });
});
