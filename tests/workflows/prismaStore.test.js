// Copyright (c) 2024-2026 nich (@nichxbt). Licensed under the Apache License, Version 2.0.
/**
 * Tests: the Postgres workflow store saves workflows and runs that have no
 * owner. Operation.userId is a required foreign key to User, and the store
 * files ownerless records under 'system', so that owner row has to exist or
 * every CLI, MCP or engine-started workflow fails on Operation_userId_fkey.
 *
 * Needs a real database: runs when DATABASE_URL is set (as in CI), skips
 * otherwise.
 *
 * @author nich (@nichxbt)
 * @license Apache-2.0
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';

const hasDb = Boolean(process.env.DATABASE_URL);

describe.skipIf(!hasDb)('PrismaStore without an owner', () => {
  let prisma;
  let PrismaStore;
  const created = [];

  beforeAll(async () => {
    ({ prisma } = await import('../../src/utils/prisma.js'));
    ({ PrismaStore } = await import('../../src/workflows/store.js'));
  });

  afterAll(async () => {
    if (created.length) {
      await prisma.operation.deleteMany({ where: { id: { in: created } } });
    }
  });

  const track = (record) => {
    created.push(record.id);
    return record;
  };

  it('saves and reads back a workflow that has no userId', async () => {
    const store = new PrismaStore(prisma);
    const saved = track(await store.saveWorkflow({ name: `ownerless-${crypto.randomUUID()}`, steps: [] }));

    const read = await store.getWorkflow(saved.id);

    expect(read?.name).toBe(saved.name);
    const op = await prisma.operation.findUnique({ where: { id: saved.id } });
    expect(op.userId).toBe('system');
  });

  it('saves a run with no userId, and one the engine filed under "system"', async () => {
    const store = new PrismaStore(prisma);
    const workflowId = crypto.randomUUID();
    const bare = track(await store.saveRun({ workflowId, status: 'completed' }));
    const engine = track(await store.saveRun({ workflowId, status: 'running', userId: 'system' }));

    expect((await store.getRun(workflowId, bare.id))?.status).toBe('completed');
    expect((await store.getRun(workflowId, engine.id))?.status).toBe('running');
  });

  it('survives several first writes at once from separate store instances', async () => {
    const saves = Array.from({ length: 5 }, (_, i) =>
      new PrismaStore(prisma).saveWorkflow({ name: `parallel-${i}-${crypto.randomUUID()}`, steps: [] }));

    const results = await Promise.all(saves);

    results.forEach(track);
    expect(results).toHaveLength(5);
  });

  it('gives the system owner a username no sign-up or X handle can take', async () => {
    const store = new PrismaStore(prisma);
    track(await store.saveWorkflow({ name: `owner-check-${crypto.randomUUID()}`, steps: [] }));

    const owner = await prisma.user.findUnique({ where: { id: 'system' } });

    expect(owner).not.toBeNull();
    expect(owner.username).not.toMatch(/^[a-zA-Z0-9_]+$/);
    expect(owner.password).toBeNull();
    expect(owner.isAdmin).toBe(false);
  });
});
