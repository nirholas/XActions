// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * Vitest global setup: make sure the generated Prisma client exists.
 *
 * The API suites boot the Express app, whose routes import the Prisma client.
 * `npm ci` does not generate it (only deploy builds run `prisma generate`), so
 * a fresh clone's `npm test` failed a dozen suites with "Cannot find module
 * '.prisma/client/default'". Generating needs only the schema, no database.
 *
 * @author nich (@nichxbt)
 * @license Apache-2.0
 */

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

export default function setup() {
  const require = createRequire(import.meta.url);
  const clientDir = path.dirname(require.resolve('@prisma/client/package.json'));
  const generated = path.join(clientDir, '..', '..', '.prisma', 'client', 'default.js');
  if (existsSync(generated)) return;
  const prismaCli = require.resolve('prisma/build/index.js');
  execFileSync(process.execPath, [prismaCli, 'generate'], { stdio: 'inherit', env: { ...process.env, PRISMA_HIDE_UPDATE_MESSAGE: '1' } });
}
