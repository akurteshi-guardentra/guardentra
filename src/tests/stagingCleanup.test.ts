// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { parseCleanupArgs, runCleanup } from '../../scripts/delete-e2e-staging-data.mjs';

const sdk = vi.hoisted(() => ({ apps: vi.fn(), init: vi.fn(), db: vi.fn(), auth: vi.fn(), storage: vi.fn() }));
vi.mock('firebase-admin/app', () => ({ getApps: sdk.apps, initializeApp: sdk.init }));
vi.mock('firebase-admin/firestore', () => ({ getFirestore: sdk.db }));
vi.mock('firebase-admin/auth', () => ({ getAuth: sdk.auth }));
vi.mock('firebase-admin/storage', () => ({ getStorage: sdk.storage }));

function fixture() {
  const mutations: string[] = [];
  const reads: string[] = [];
  const log = vi.fn();
  const ref = (path: string) => ({
    path,
    get: async () => { reads.push(path); return { exists: true }; },
    delete: async () => { mutations.push(`doc:${path}`); },
    listCollections: async () => path.startsWith('assessments/') ? [{
      path: `${path}/synthetic-child`, limit: () => ({ get: async () => {
        reads.push('subcollection');
        return { empty: false, size: 1, docs: [{ ref: { path: 'synthetic-child/row' } }] };
      } }),
    }] : [],
  });
  const db = {
    collection: (path: string) => ({ doc: (id: string) => ref(`${path}/${id}`) }),
    batch: () => ({
      delete: (doc: { path: string }) => mutations.push(`batch-delete:${doc.path}`),
      commit: async () => { mutations.push('batch-commit'); },
    }),
  };
  const auth = { deleteUser: async (id: string) => { mutations.push(`auth:${id}`); } };
  const bucket = { getFiles: async ({ prefix }: { prefix: string }) => {
    reads.push(`storage:${prefix}`);
    return [[{ name: `${prefix}fixture.pdf`, delete: async () => { mutations.push('storage-delete'); } }]];
  } };
  // Partial SDK fixture implements only the methods exercised by this script.
  const createClients = vi.fn(async () => ({ db, auth, bucket }) as any);
  return { mutations, reads, log, createClients };
}

describe('#124 staging cleanup requires explicit apply', () => {
  it.each([{ args: [] }, { args: ['--dry-run'] }])('performs zero mutations for $args', async ({ args }) => {
    const f = fixture();
    await runCleanup({ args, createClients: f.createClients, log: f.log });
    expect(f.createClients).toHaveBeenCalledOnce();
    expect(f.reads.length).toBeGreaterThan(0);
    expect(f.mutations).toEqual([]);
    expect(f.log.mock.calls.flat().join(' ')).toContain('DRY RUN complete');
    expect(f.log.mock.calls.flat().join(' ')).toContain('audit_material_intents: NOT deleted');
  });

  it('allows every existing mutation category only for explicit --apply', async () => {
    const f = fixture();
    await runCleanup({ args: ['--apply'], createClients: f.createClients, log: f.log });
    expect(f.mutations.filter(item => item.startsWith('doc:'))).toHaveLength(7);
    expect(f.mutations).toContain('batch-delete:synthetic-child/row');
    expect(f.mutations).toContain('batch-commit');
    expect(f.mutations.some(item => item.startsWith('auth:'))).toBe(true);
    expect(f.mutations).toContain('storage-delete');
    expect(f.mutations.join(' ')).not.toContain('audit_material_intents');
  });

  it.each([
    { args: ['--aply'] }, { args: ['--apply=true'] }, { args: ['--apply', '--dry-run'] },
    { args: ['--dry-run', '--apply'] }, { args: ['--project', 'guardentra-prod'] },
  ])('refuses $args before initializing clients', async ({ args }) => {
    const f = fixture();
    await expect(runCleanup({ args, createClients: f.createClients, log: f.log })).rejects.toThrow();
    expect(f.createClients).not.toHaveBeenCalled();
    expect(f.mutations).toEqual([]);
  });

  it('refuses a preinitialized Firebase app aimed at another project before service access', async () => {
    sdk.apps.mockReturnValue([{ name: '[DEFAULT]', options: { projectId: 'guardentra-prod', storageBucket: 'guardentra-prod.firebasestorage.app' } }]);
    await expect(runCleanup({ args: ['--apply'] })).rejects.toThrow('fixed staging project and bucket');
    expect(sdk.init).not.toHaveBeenCalled();
    expect(sdk.db).not.toHaveBeenCalled();
    expect(sdk.auth).not.toHaveBeenCalled();
    expect(sdk.storage).not.toHaveBeenCalled();
  });

  it('fails the actual CLI on unsupported arguments before Firebase/credentials are needed', () => {
    const result = spawnSync(process.execPath, ['scripts/delete-e2e-staging-data.mjs', '--aply'], { encoding: 'utf8' });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Unknown argument');
    expect(result.stdout).toBe('');
  });

  it('parses no flags as dry run and only --apply as destructive mode', () => {
    expect(parseCleanupArgs()).toEqual({ dryRun: true });
    expect(parseCleanupArgs(['--dry-run'])).toEqual({ dryRun: true });
    expect(parseCleanupArgs(['--apply'])).toEqual({ dryRun: false });
  });
});
