// @vitest-environment node
import type { Request, Response } from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// #17 through the real /api/ai router: the single model-call function reports
// each call, and the journal entry is written before the result is returned.
// No listener, model request, Firebase connection or tenant data is used.

const boundary = vi.hoisted(() => ({
  generate: vi.fn(),
  profileRead: vi.fn(),
  create: vi.fn(),
  createdIn: [] as string[],
}));
vi.mock('@google/genai', () => ({
  GoogleGenAI: class { models = { generateContent: boundary.generate }; },
  Type: {},
}));
vi.mock('firebase-admin/app', () => ({ getApps: () => [{}] }));
vi.mock('firebase-admin/auth', () => ({ getAuth: () => ({ verifyIdToken: vi.fn() }) }));
vi.mock('../../server/lib/adminDb', () => ({
  getAdminDb: () => ({
    collection: (name: string) => ({
      doc: (id: string) => ({
        get: boundary.profileRead,
        create: (data: unknown) => {
          boundary.createdIn.push(`${name}/${id}`);
          return boundary.create(data);
        },
      }),
    }),
  }),
}));
vi.mock('../../server/middleware/requireFirebaseAuth', () => ({
  ensureAdmin: vi.fn(),
  isProductionLike: () => true,
}));

const SECRET_PROMPT = 'synthetic prompt about Northwind Cold Storage';
const SECRET_RESULT = 'synthetic model result naming Northwind Cold Storage';
const member = { uid: 'synthetic-member' };

let router: (typeof import('../../server/routes/ai'))['default'];

beforeAll(async () => {
  vi.stubEnv('APP_ENV', 'production');
  vi.stubEnv('GEMINI_API_KEY', 'synthetic-test-key');
  router = (await import('../../server/routes/ai')).default;
});
afterAll(() => vi.unstubAllEnvs());
beforeEach(() => {
  vi.clearAllMocks();
  boundary.createdIn.length = 0;
  boundary.generate.mockResolvedValue({ text: SECRET_RESULT, modelVersion: 'gemini-synthetic-001' });
  boundary.create.mockResolvedValue(undefined);
  boundary.profileRead.mockResolvedValue({
    exists: true,
    data: () => ({ organizationId: 'synthetic-org', role: 'admin', seatCountApplied: true }),
  });
});

function dispatch(path: string, body: Record<string, unknown>) {
  return new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
    const req = {
      method: 'POST', url: path,
      get path() { return path; },
      headers: { authorization: 'Bearer synthetic-token' }, user: member, body,
    } as unknown as Request;
    let status = 200;
    const res = {
      get statusCode() { return status; },
      status(code: number) { status = code; return res; },
      setHeader() { return res; },
      json(payload: Record<string, unknown>) {
        resolve({ status, body: payload });
        return res;
      },
    } as unknown as Response;
    (router as unknown as {
      handle(req: Request, res: Response, next: (err?: unknown) => void): void;
    }).handle(req, res, (err?: unknown) => {
      if (err) reject(err);
      else resolve({ status: 404, body: {} });
    });
  });
}

describe('#17 AI provenance on the real /api/ai router', () => {
  it('a returned model result has exactly one journal entry, written first, holding sizes and names only', async () => {
    let createdBeforeAnswer = false;
    boundary.create.mockImplementation(async () => {
      createdBeforeAnswer = true;
    });
    const result = await dispatch('/generate', { prompt: SECRET_PROMPT });

    expect(result.status).toBe(200);
    expect(result.body.text).toBe(SECRET_RESULT);
    expect(createdBeforeAnswer).toBe(true);
    expect(boundary.generate).toHaveBeenCalledOnce();
    expect(boundary.create).toHaveBeenCalledOnce();
    expect(boundary.createdIn).toHaveLength(1);
    expect(boundary.createdIn[0]).toMatch(/^audit_material_intents\/mat_[0-9a-f]{64}$/);

    const stored = boundary.create.mock.calls[0][0] as { envelope: Record<string, any> };
    expect(stored.envelope.tenantId).toBe('synthetic-org');
    expect(stored.envelope.eventType).toBe('ai.result_generated');
    expect(stored.envelope.actorId).toBe('synthetic-member');
    expect(stored.envelope.payload).toEqual({
      operation: 'generate',
      model: 'gemini-synthetic-001',
      modelCalls: 1,
      templateVersion: 'caller-supplied',
      outcome: 'returned',
      promptChars: SECRET_PROMPT.length,
      responseChars: SECRET_RESULT.length,
    });
    const text = JSON.stringify(stored);
    expect(text).not.toContain('Northwind');
    expect(text).not.toContain('synthetic prompt');
  });

  it('an entry that cannot be written holds the answer back with a plain message and no result text', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    boundary.create.mockRejectedValue(new Error('synthetic journal outage'));
    const result = await dispatch('/generate', { prompt: SECRET_PROMPT });
    error.mockRestore();

    expect(result.status).toBe(503);
    expect(result.body).toEqual({
      error: 'The AI result could not be recorded, so it was not returned. Please try again.',
      code: 'AI_PROVENANCE_UNAVAILABLE',
    });
    expect(JSON.stringify(result.body)).not.toContain('Northwind');
  });

  it('a refused request reaches no model and writes nothing', async () => {
    const result = await dispatch('/generate', { prompt: '' });
    expect(result.status).toBe(400);
    expect(boundary.generate).not.toHaveBeenCalled();
    expect(boundary.create).not.toHaveBeenCalled();
  });

  it('a rule-based mapping returned after an empty model answer is not recorded and is not held back', async () => {
    boundary.generate.mockResolvedValue({ text: '{"mappings":[]}', modelVersion: 'gemini-synthetic-001' });
    boundary.create.mockRejectedValue(new Error('synthetic journal outage'));
    const result = await dispatch('/framework-map', {
      fromPackId: 'pack-v1',
      toPackId: 'pack-v2',
      removed: [{ controlKey: 'A.1', text: 'Encryption of stored customer records' }],
      added: [{ controlKey: 'B.1', text: 'Encryption of customer records at rest' }],
    });
    expect(result.status).toBe(200);
    expect(result.body.source).toBe('heuristic');
    expect(boundary.generate).toHaveBeenCalledOnce();
    expect(boundary.create).not.toHaveBeenCalled();
  });

  it('a model mapping that is used is recorded under its own operation and template', async () => {
    boundary.generate.mockResolvedValue({
      text: JSON.stringify({
        mappings: [{ fromControlKey: 'A.1', toControlKey: 'B.1', confidence: 0.9, rationale: 'same', needsReview: false }],
      }),
      modelVersion: 'gemini-synthetic-001',
    });
    const result = await dispatch('/framework-map', {
      fromPackId: 'pack-v1',
      toPackId: 'pack-v2',
      removed: [{ controlKey: 'A.1', text: 'Encryption of stored customer records' }],
      added: [{ controlKey: 'B.1', text: 'Encryption of customer records at rest' }],
    });
    expect(result.status).toBe(200);
    expect(result.body.source).toBe('ai');
    expect(boundary.create).toHaveBeenCalledOnce();
    const stored = boundary.create.mock.calls[0][0] as { envelope: Record<string, any> };
    expect(stored.envelope.payload.operation).toBe('framework-map');
    expect(stored.envelope.payload.templateVersion).toBe('framework-map-v1');
  });
});
