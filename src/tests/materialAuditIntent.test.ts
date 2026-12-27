import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MATERIAL_AUDIT_COLLECTION,
  buildMaterialAuditIntentDocument,
  commitPreparedMaterialAuditIntent,
  materialAuditEventId,
  prepareMaterialAuditIntent,
  processMaterialAuditIntentBatch,
  type MaterialAuditIntentDocument,
} from '../../server/lib/audit/materialIntent';

type Stored = Map<string, Record<string, any>>;

function fakeFirestore(
  initial: Record<string, Record<string, any>> = {},
  options: { missingIndex?: boolean; queryError?: Error } = {},
) {
  const rows: Stored = new Map(Object.entries(initial));

  const makeRef = (id: string) => ({
    id,
    path: `${MATERIAL_AUDIT_COLLECTION}/${id}`,
    async update(patch: Record<string, unknown>) {
      const current = rows.get(id);
      if (!current) throw new Error(`missing ${id}`);
      rows.set(id, { ...current, ...patch });
    },
  });

  const db = {
    collection(name: string) {
      expect(name).toBe(MATERIAL_AUDIT_COLLECTION);
      return {
        doc(id: string) {
          return makeRef(id);
        },
        where(field: string, op: string, values: string[]) {
          expect(field).toBe('state');
          expect(op).toBe('in');
          return {
            orderBy(orderField: string, direction: string) {
              expect(orderField).toBe('createdAt');
              expect(direction).toBe('asc');
              return {
                limit(limit: number) {
                  return {
                    async get() {
                      if (options.queryError) throw options.queryError;
                      if (options.missingIndex) {
                        throw Object.assign(new Error('9 FAILED_PRECONDITION: The query requires an index.'), {
                          code: 9,
                        });
                      }
                      const docs = [...rows.entries()]
                        .filter(([, data]) => values.includes(String(data.state)))
                        .sort(([, a], [, b]) => String(a.createdAt).localeCompare(String(b.createdAt)))
                        .slice(0, limit)
                        .map(([id]) => ({ ref: makeRef(id) }));
                      return { docs };
                    },
                  };
                },
              };
            },
          };
        },
      };
    },
    async runTransaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
      const tx = {
        async get(ref: { id: string }) {
          const data = rows.get(ref.id);
          return {
            exists: Boolean(data),
            data: () => (data ? { ...data } : undefined),
          };
        },
        update(ref: { id: string }, patch: Record<string, unknown>) {
          const current = rows.get(ref.id);
          if (!current) throw new Error(`missing ${ref.id}`);
          rows.set(ref.id, { ...current, ...patch });
        },
        create(ref: { id: string }, data: Record<string, unknown>) {
          if (rows.has(ref.id)) throw new Error('already exists');
          rows.set(ref.id, { ...data });
        },
      };
      return fn(tx);
    },
  };

  return { db: db as any, rows, makeRef };
}

describe('#156 durable material audit intent', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('builds stable deterministic event ids for the same semantic transition', () => {
    const a = materialAuditEventId([
      'org-1',
      'decision.finalized',
      'asm-1',
      'submission-1',
      'approved',
    ]);
    const b = materialAuditEventId([
      'org-1',
      'decision.finalized',
      'asm-1',
      'submission-1',
      'approved',
    ]);
    const changed = materialAuditEventId([
      'org-1',
      'decision.finalized',
      'asm-1',
      'submission-2',
      'approved',
    ]);

    expect(a).toBe(b);
    expect(a).toMatch(/^mat_[a-f0-9]{64}$/);
    expect(changed).not.toBe(a);
  });

  it('prepares a journal read before the caller commits product and audit writes', async () => {
    const { db, rows } = fakeFirestore();
    const tx = {
      get: vi.fn(async () => ({ exists: false })),
      create: vi.fn(),
    } as any;

    const eventId = materialAuditEventId(['org-1', 'decision.finalized', 'asm-1']);
    const prepared = await prepareMaterialAuditIntent(tx, db, {
      eventId,
      tenantId: 'org-1',
      eventType: 'decision.finalized',
      actorId: 'user-1',
      objectType: 'assessment',
      objectId: 'asm-1',
      payload: { outcome: 'approved' },
    });

    expect(tx.get).toHaveBeenCalledTimes(1);
    expect(prepared.exists).toBe(false);
    expect(prepared.document.state).toBe('pending');
    commitPreparedMaterialAuditIntent(tx, prepared);
    expect(tx.create).toHaveBeenCalledTimes(1);
    expect(rows.size).toBe(0);
  });

  it('leaves a durable pending document while the audit spine is disabled', async () => {
    vi.stubEnv('AUDIT_SPINE_ENABLED', 'false');
    const eventId = materialAuditEventId(['org-1', 'decision.finalized', 'asm-1']);
    const doc = buildMaterialAuditIntentDocument({
      eventId,
      tenantId: 'org-1',
      eventType: 'decision.finalized',
      objectType: 'assessment',
      objectId: 'asm-1',
    });
    const { db, rows } = fakeFirestore({ [eventId]: doc });

    const emit = vi.fn();
    await expect(
      processMaterialAuditIntentBatch(10, { db, emit: emit as any }),
    ).resolves.toBe(0);

    expect(emit).not.toHaveBeenCalled();
    expect(rows.get(eventId)?.state).toBe('pending');
  });

  it('recovers a lost acknowledgement without duplicating the audit event', async () => {
    vi.stubEnv('AUDIT_SPINE_ENABLED', 'true');
    vi.stubEnv('AUDIT_MATERIAL_MAX_ATTEMPTS', '8');

    const eventId = materialAuditEventId(['org-1', 'decision.finalized', 'asm-1']);
    const doc = buildMaterialAuditIntentDocument({
      eventId,
      tenantId: 'org-1',
      eventType: 'decision.finalized',
      actorId: 'user-1',
      objectType: 'assessment',
      objectId: 'asm-1',
      payload: { outcome: 'approved' },
    });
    const { db, rows } = fakeFirestore({ [eventId]: doc });

    const emit = vi
      .fn()
      .mockRejectedValueOnce(new Error('response lost after durable outbox insert'))
      .mockResolvedValueOnce({ queued: false, eventId, duplicate: true });

    const t0 = new Date('2026-10-07T12:00:00.000Z');
    await expect(
      processMaterialAuditIntentBatch(10, {
        db,
        emit: emit as any,
        now: () => t0,
      }),
    ).resolves.toBe(0);

    expect(rows.get(eventId)?.state).toBe('pending');
    expect(rows.get(eventId)?.attempts).toBe(1);
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls[0][0].eventId).toBe(eventId);

    const t1 = new Date(t0.getTime() + 5_000);
    await expect(
      processMaterialAuditIntentBatch(10, {
        db,
        emit: emit as any,
        now: () => t1,
      }),
    ).resolves.toBe(1);

    expect(emit).toHaveBeenCalledTimes(2);
    expect(emit.mock.calls[1][0].eventId).toBe(eventId);
    expect(rows.get(eventId)?.state).toBe('relayed');
    expect(rows.get(eventId)?.lastError).toBeNull();
  });

  it('runs durable Firestore relay before draining the Postgres outbox', () => {
    const worker = readFileSync(
      resolve(process.cwd(), 'server/lib/audit/worker.ts'),
      'utf8',
    );
    const materialIndex = worker.indexOf('await processMaterialAuditIntentBatch()');
    const outboxIndex = worker.indexOf('await processAuditOutboxBatch()');

    expect(materialIndex).toBeGreaterThan(-1);
    expect(outboxIndex).toBeGreaterThan(materialIndex);
  });

  it('reclaims a stale processing lease using the same event id', async () => {
    vi.stubEnv('AUDIT_SPINE_ENABLED', 'true');

    const eventId = materialAuditEventId(['org-1', 'decision.finalized', 'asm-2']);
    const base = buildMaterialAuditIntentDocument({
      eventId,
      tenantId: 'org-1',
      eventType: 'decision.finalized',
      objectType: 'assessment',
      objectId: 'asm-2',
    });
    const stale: MaterialAuditIntentDocument = {
      ...base,
      state: 'processing',
      leaseUntilMs: new Date('2026-10-07T11:59:00.000Z').getTime(),
    };
    const { db, rows } = fakeFirestore({ [eventId]: stale });
    const emit = vi.fn(async () => ({ queued: true, eventId }));

    await expect(
      processMaterialAuditIntentBatch(10, {
        db,
        emit: emit as any,
        now: () => new Date('2026-10-07T12:00:00.000Z'),
      }),
    ).resolves.toBe(1);

    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ eventId }));
    expect(rows.get(eventId)?.state).toBe('relayed');
  });
  it('relays a backlog oldest first, whatever the document ids are', async () => {
    vi.stubEnv('AUDIT_SPINE_ENABLED', 'true');
    vi.stubEnv('AUDIT_DATABASE_URL', 'postgres://audit.invalid/db');
    const make = (objectId: string, createdAt: string) => {
      const eventId = materialAuditEventId(['org-1', 'vendor.created', objectId]);
      const doc = buildMaterialAuditIntentDocument({
        eventId,
        tenantId: 'org-1',
        eventType: 'vendor.created',
        objectType: 'vendor',
        objectId,
      });
      return [eventId, { ...doc, createdAt }] as const;
    };
    // Insertion order is deliberately not time order.
    const entries = [
      make('third', '2026-12-03T10:00:00.000Z'),
      make('first', '2026-12-01T10:00:00.000Z'),
      make('fourth', '2026-12-04T10:00:00.000Z'),
      make('second', '2026-12-02T10:00:00.000Z'),
    ];
    const { db, rows } = fakeFirestore(Object.fromEntries(entries));
    const relayedObjects: string[] = [];
    const emit = vi.fn(async (envelope: any) => {
      relayedObjects.push(envelope.objectId);
      return { accepted: true } as any;
    });

    // Two per tick: the order has to hold across ticks as well.
    expect(await processMaterialAuditIntentBatch(2, { db, emit })).toBe(2);
    expect(await processMaterialAuditIntentBatch(2, { db, emit })).toBe(2);

    expect(relayedObjects).toEqual(['first', 'second', 'third', 'fourth']);
    expect([...rows.values()].every((row) => row.state === 'relayed')).toBe(true);
  });

  it('relays nothing and counts no attempt while the replay index is missing', async () => {
    vi.stubEnv('AUDIT_SPINE_ENABLED', 'true');
    vi.stubEnv('AUDIT_DATABASE_URL', 'postgres://audit.invalid/db');
    const eventId = materialAuditEventId(['org-1', 'vendor.created', 'v-1']);
    const doc = buildMaterialAuditIntentDocument({
      eventId,
      tenantId: 'org-1',
      eventType: 'vendor.created',
      objectType: 'vendor',
      objectId: 'v-1',
    });
    const { db, rows } = fakeFirestore({ [eventId]: doc }, { missingIndex: true });
    const emit = vi.fn();
    const logError = vi.fn();
    const now = () => new Date('2026-12-26T10:00:00.000Z');

    expect(await processMaterialAuditIntentBatch(20, { db, emit, logError, now })).toBe(0);
    expect(await processMaterialAuditIntentBatch(20, { db, emit, logError, now })).toBe(0);

    expect(emit).not.toHaveBeenCalled();
    expect(rows.get(eventId)).toMatchObject({ state: 'pending', attempts: 0 });
    // Said once, not on every poll.
    expect(logError).toHaveBeenCalledTimes(1);
    expect(logError.mock.calls[0][0]).toContain('index is missing');
  });

  it('declares the replay index next to the code that needs it', () => {
    const indexes = JSON.parse(readFileSync(resolve(process.cwd(), 'firestore.indexes.json'), 'utf8'));
    const match = indexes.indexes.find(
      (index: any) =>
        index.collectionGroup === MATERIAL_AUDIT_COLLECTION &&
        index.queryScope === 'COLLECTION' &&
        JSON.stringify(index.fields) ===
          JSON.stringify([
            { fieldPath: 'state', order: 'ASCENDING' },
            { fieldPath: 'createdAt', order: 'ASCENDING' },
          ]),
    );
    expect(match).toBeTruthy();
  });
  it('lets nothing newer pass an entry that failed, and resumes in order', async () => {
    vi.stubEnv('AUDIT_SPINE_ENABLED', 'true');
    vi.stubEnv('AUDIT_DATABASE_URL', 'postgres://audit.invalid/db');
    const make = (objectId: string, createdAt: string) => {
      const eventId = materialAuditEventId(['org-1', 'vendor.created', objectId]);
      const doc = buildMaterialAuditIntentDocument({
        eventId,
        tenantId: 'org-1',
        eventType: 'vendor.created',
        objectType: 'vendor',
        objectId,
      });
      return [eventId, { ...doc, createdAt }] as const;
    };
    const { db, rows } = fakeFirestore(
      Object.fromEntries([
        make('first', '2026-12-01T10:00:00.000Z'),
        make('second', '2026-12-02T10:00:00.000Z'),
        make('third', '2026-12-03T10:00:00.000Z'),
      ]),
    );
    const relayedObjects: string[] = [];
    let failSecondOnce = true;
    const emit = vi.fn(async (envelope: any) => {
      if (envelope.objectId === 'second' && failSecondOnce) {
        failSecondOnce = false;
        throw new Error('database briefly away');
      }
      relayedObjects.push(envelope.objectId);
      return { accepted: true } as any;
    });
    let clock = new Date('2026-12-26T10:00:00.000Z').getTime();
    const now = () => new Date(clock);

    expect(await processMaterialAuditIntentBatch(20, { db, emit, now })).toBe(1);
    expect(relayedObjects).toEqual(['first']);

    // Still backing off: the queue waits behind it.
    expect(await processMaterialAuditIntentBatch(20, { db, emit, now })).toBe(0);
    expect(relayedObjects).toEqual(['first']);

    clock += 60 * 60_000;
    expect(await processMaterialAuditIntentBatch(20, { db, emit, now })).toBe(2);
    expect(relayedObjects).toEqual(['first', 'second', 'third']);
    expect([...rows.values()].every((row) => row.state === 'relayed')).toBe(true);
  });

  it('lets nothing newer pass an entry another instance is holding', async () => {
    vi.stubEnv('AUDIT_SPINE_ENABLED', 'true');
    vi.stubEnv('AUDIT_DATABASE_URL', 'postgres://audit.invalid/db');
    const nowMs = new Date('2026-12-26T10:00:00.000Z').getTime();
    const older = materialAuditEventId(['org-1', 'vendor.created', 'older']);
    const newer = materialAuditEventId(['org-1', 'vendor.created', 'newer']);
    const base = (eventId: string, objectId: string) =>
      buildMaterialAuditIntentDocument({
        eventId,
        tenantId: 'org-1',
        eventType: 'vendor.created',
        objectType: 'vendor',
        objectId,
      });
    const { db, rows } = fakeFirestore({
      [newer]: { ...base(newer, 'newer'), createdAt: '2026-12-02T10:00:00.000Z' },
      [older]: {
        ...base(older, 'older'),
        createdAt: '2026-12-01T10:00:00.000Z',
        state: 'processing',
        leaseUntilMs: nowMs + 30_000,
      },
    });
    const emit = vi.fn();

    expect(await processMaterialAuditIntentBatch(20, { db, emit, now: () => new Date(nowMs) })).toBe(0);
    expect(emit).not.toHaveBeenCalled();
    expect(rows.get(newer)?.state).toBe('pending');
  });

  it('still throws query errors that are not a missing index', async () => {
    vi.stubEnv('AUDIT_SPINE_ENABLED', 'true');
    vi.stubEnv('AUDIT_DATABASE_URL', 'postgres://audit.invalid/db');
    const unavailable = Object.assign(new Error('14 UNAVAILABLE'), { code: 14 });
    const { db } = fakeFirestore({}, { queryError: unavailable });
    await expect(processMaterialAuditIntentBatch(20, { db, emit: vi.fn() })).rejects.toThrow('UNAVAILABLE');

    const otherPrecondition = Object.assign(new Error('9 FAILED_PRECONDITION: something else'), { code: 9 });
    const second = fakeFirestore({}, { queryError: otherPrecondition });
    await expect(
      processMaterialAuditIntentBatch(20, { db: second.db, emit: vi.fn() }),
    ).rejects.toThrow('something else');
  });
  it('goes on after an entry gave up, and stops when the relay skips one', async () => {
    vi.stubEnv('AUDIT_SPINE_ENABLED', 'true');
    vi.stubEnv('AUDIT_DATABASE_URL', 'postgres://audit.invalid/db');
    const make = (objectId: string, createdAt: string, attempts = 0) => {
      const eventId = materialAuditEventId(['org-1', 'vendor.created', objectId]);
      const doc = buildMaterialAuditIntentDocument({
        eventId,
        tenantId: 'org-1',
        eventType: 'vendor.created',
        objectType: 'vendor',
        objectId,
      });
      return [eventId, { ...doc, createdAt, attempts }] as const;
    };
    const lastTry = make('older', '2026-12-01T10:00:00.000Z', 7);
    const newer = make('newer', '2026-12-02T10:00:00.000Z');
    const gaveUp = fakeFirestore(Object.fromEntries([lastTry, newer]));
    const failOlder = vi.fn(async (envelope: any) => {
      if (envelope.objectId === 'older') throw new Error('never works');
      return { queued: true } as any;
    });
    expect(await processMaterialAuditIntentBatch(20, { db: gaveUp.db, emit: failOlder })).toBe(1);
    expect(gaveUp.rows.get(lastTry[0])?.state).toBe('dead');
    expect(gaveUp.rows.get(newer[0])?.state).toBe('relayed');

    const skipping = fakeFirestore(
      Object.fromEntries([make('older', '2026-12-01T10:00:00.000Z'), newer]),
    );
    const skipFirst = vi
      .fn()
      .mockResolvedValueOnce({ queued: false, skipped: true, reason: 'no_database' })
      .mockResolvedValue({ queued: true });
    expect(await processMaterialAuditIntentBatch(20, { db: skipping.db, emit: skipFirst })).toBe(0);
    expect(skipFirst).toHaveBeenCalledTimes(1);
    expect([...skipping.rows.values()].map((row) => row.state)).toEqual(['pending', 'pending']);
  });
});
