// @vitest-environment node
import type { AddressInfo } from 'node:net';
import express, { type Request } from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AI_PROVENANCE_UNAVAILABLE_MESSAGE,
  AI_RESULT_EVENT,
  aiOperationFromPath,
  createAiProvenance,
  liveAiProvenanceDeps,
  reportModelCall,
  type AiProvenanceActor,
  type AiProvenanceDeps,
} from '../../server/lib/aiProvenance';
import aiRoutes from '../../server/routes/ai';
import { activityAction } from '../lib/activityHistory';

const SECRET_PROMPT = 'Synthetic prompt text that must never be stored';
const SECRET_RESULT = 'Synthetic model answer that must never be stored';

const MEMBER: AiProvenanceActor = {
  tenantId: 'org-a',
  actorId: 'user-1',
  actorType: 'user',
  objectType: null,
  objectId: null,
};

const servers: Array<{ close: () => void }> = [];
afterEach(() => {
  while (servers.length) servers.pop()!.close();
  vi.restoreAllMocks();
});

async function serve(overrides: Partial<AiProvenanceDeps> = {}) {
  const recorded: any[] = [];
  const order: string[] = [];
  const deps: AiProvenanceDeps = {
    resolveActor: async () => MEMBER,
    record: async (envelope) => {
      order.push('recorded');
      recorded.push(envelope);
    },
    productionLike: () => true,
    now: () => new Date('2026-12-23T12:00:00.000Z'),
    newId: () => `id-${recorded.length + 1}`,
    ...overrides,
  };
  const app = express();
  app.use(express.json());
  app.use(createAiProvenance(deps));

  const model = async (name = 'gemini-test-001') => {
    reportModelCall({ model: name, promptChars: SECRET_PROMPT.length, responseChars: SECRET_RESULT.length });
  };
  app.post('/generate', async (_req, res) => {
    await model();
    order.push('handler-sends');
    res.json({ text: SECRET_RESULT });
  });
  app.post('/analyze', async (_req, res) => {
    await model('gemini-a');
    await model('gemini-b');
    res.json({ ok: true });
  });
  app.post('/slow', async (req, res) => {
    await new Promise((r) => setTimeout(r, 30));
    await model(`gemini-${req.body.tag}`);
    res.json({ tag: req.body.tag });
  });
  app.post('/refused', (_req, res) => res.status(400).json({ error: 'prompt is required' }));
  app.post('/rule-based', (_req, res) => res.json({ mappings: [], source: 'heuristic' }));
  app.post('/demo', async (_req, res) => {
    await model();
    res.json({ text: 'canned', isMock: true });
  });
  app.post('/upstream-failed', async (_req, res) => {
    await model();
    res.status(502).json({ error: 'AI failed' });
  });
  app.post('/assessment-review', async (_req, res) => {
    await model();
    res.json({ review: {} });
  });
  app.post('/standard-check', async (_req, res) => {
    await model();
    res.json({ check: {} });
  });
  app.get('/generate', async (_req, res) => {
    await model();
    res.json({ ok: true });
  });

  const server = app.listen(0, '127.0.0.1');
  servers.push(server);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (path: string, body: unknown = { prompt: SECRET_PROMPT }, method = 'POST') => {
    const response = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: method === 'POST' ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: await response.json() };
  };
  return { call, recorded, order };
}

describe('#17 AI provenance', () => {
  it('writes one journal entry before a model result is returned', async () => {
    const { call, recorded, order } = await serve();
    const response = await call('/generate');
    expect(response).toEqual({ status: 200, body: { text: SECRET_RESULT } });
    expect(order).toEqual(['handler-sends', 'recorded']);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      tenantId: 'org-a',
      eventType: AI_RESULT_EVENT,
      actorId: 'user-1',
      actorType: 'user',
      createdAt: '2026-12-23T12:00:00.000Z',
    });
    expect(recorded[0].eventId).toMatch(/^mat_[0-9a-f]{64}$/);
    expect(recorded[0].payload).toEqual({
      operation: 'generate',
      model: 'gemini-test-001',
      modelCalls: 1,
      templateVersion: 'caller-supplied',
      outcome: 'returned',
      promptChars: SECRET_PROMPT.length,
      responseChars: SECRET_RESULT.length,
    });
  });

  it('never stores the prompt or the result', async () => {
    const { call, recorded } = await serve();
    await call('/generate');
    const stored = JSON.stringify(recorded);
    expect(stored).not.toContain(SECRET_PROMPT);
    expect(stored).not.toContain(SECRET_RESULT);
  });

  it('names the server template and the last model when an operation calls the model more than once', async () => {
    const { call, recorded } = await serve();
    await call('/analyze');
    expect(recorded[0].payload).toMatchObject({
      operation: 'analyze',
      templateVersion: 'analyze-v1',
      model: 'gemini-b',
      modelCalls: 2,
    });
  });

  it('writes nothing when no model answered', async () => {
    const { call, recorded } = await serve();
    expect((await call('/refused')).status).toBe(400);
    expect((await call('/rule-based')).status).toBe(200);
    expect((await call('/demo')).body.isMock).toBe(true);
    expect((await call('/upstream-failed')).status).toBe(502);
    expect((await call('/generate', undefined, 'GET')).status).toBe(200);
    expect(recorded).toHaveLength(0);
  });

  it('leaves the AI evidence review to its own entries', async () => {
    const { call, recorded } = await serve();
    expect((await call('/assessment-review')).status).toBe(200);
    expect(recorded).toHaveLength(0);
  });

  it('leaves the check against the vendor standard to its own entries (#436 B11)', async () => {
    const { call, recorded } = await serve();
    expect((await call('/standard-check')).status).toBe(200);
    expect(recorded).toHaveLength(0);
  });

  it('does not return a result it could not record', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { call } = await serve({
      record: async () => {
        throw new Error('firestore unavailable');
      },
    });
    const response = await call('/generate');
    expect(response.status).toBe(503);
    expect(response.body).toEqual({
      error: AI_PROVENANCE_UNAVAILABLE_MESSAGE,
      code: 'AI_PROVENANCE_UNAVAILABLE',
    });
    expect(JSON.stringify(response.body)).not.toContain(SECRET_RESULT);
  });

  it('refuses when the caller has no organization on a production-like server', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { call, recorded } = await serve({ resolveActor: async () => null });
    expect((await call('/generate')).status).toBe(503);
    expect(recorded).toHaveLength(0);
  });

  it('keeps local demos working without a journal', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const noOrg = await serve({ resolveActor: async () => null, productionLike: () => false });
    expect((await noOrg.call('/generate')).status).toBe(200);
    const broken = await serve({
      productionLike: () => false,
      record: async () => {
        throw new Error('no emulator');
      },
    });
    expect((await broken.call('/generate')).status).toBe(200);
  });

  it('keeps two requests at the same time apart', async () => {
    const { call, recorded } = await serve();
    const [one, two] = await Promise.all([call('/slow', { tag: 'one' }), call('/slow', { tag: 'two' })]);
    expect(one.body).toEqual({ tag: 'one' });
    expect(two.body).toEqual({ tag: 'two' });
    expect(recorded.map((entry) => entry.payload.model).sort()).toEqual(['gemini-one', 'gemini-two']);
    expect(recorded.every((entry) => entry.payload.modelCalls === 1)).toBe(true);
    expect(new Set(recorded.map((entry) => entry.eventId)).size).toBe(2);
  });

  it('a model call outside a request is ignored', () => {
    expect(() => reportModelCall({ model: 'x', promptChars: 1, responseChars: 1 })).not.toThrow();
  });

  it('reads the operation from the path', () => {
    expect(aiOperationFromPath('/propose-answers')).toBe('propose-answers');
    expect(aiOperationFromPath('/Generate/')).toBe('generate');
    expect(aiOperationFromPath('/')).toBe('');
  });

  it('is mounted on the AI router after the seat check and the rate limiter, before every route', () => {
    const stack = (aiRoutes as unknown as { stack: { name: string; route?: unknown }[] }).stack;
    const names = stack.map((layer) => (layer.route ? 'route' : layer.name));
    const provenance = names.indexOf('aiProvenance');
    expect(provenance).toBeGreaterThan(names.indexOf('requireClaimedInviteSeat'));
    expect(provenance).toBeGreaterThan(0);
    expect(names.indexOf('route')).toBeGreaterThan(provenance);
    expect(names.slice(0, provenance).filter((name) => name === 'route')).toHaveLength(0);
  });
});

describe('#17 who the entry is written for', () => {
  function fakeDb(docs: Record<string, Record<string, unknown>>) {
    const created: Array<{ path: string; data: any }> = [];
    const db = {
      collection: (name: string) => ({
        doc: (id: string) => ({
          get: async () => ({ data: () => docs[`${name}/${id}`] }),
          create: async (data: unknown) => {
            created.push({ path: `${name}/${id}`, data });
          },
        }),
      }),
    };
    return { db: db as never, created };
  }
  const request = (user: unknown) => ({ user }) as unknown as Request;

  it('a member is recorded under the organization in their server-side profile', async () => {
    const { db } = fakeDb({ 'users/user-1': { organizationId: 'org-a' } });
    const deps = liveAiProvenanceDeps(() => db, () => true);
    expect(await deps.resolveActor(request({ uid: 'user-1' }))).toEqual(MEMBER);
    expect(await deps.resolveActor(request({ uid: 'stranger' }))).toBeNull();
    expect(await deps.resolveActor(request(undefined))).toBeNull();
  });

  it('a vendor on a link is recorded under the organization that owns the assessment', async () => {
    const { db } = fakeDb({
      'assessments/asm-1': { organizationId: 'org-a' },
      'users/portal-1': { organizationId: 'org-other' },
    });
    const deps = liveAiProvenanceDeps(() => db, () => true);
    expect(await deps.resolveActor(request({ uid: 'portal-1', portalAssessmentId: 'asm-1' }))).toEqual({
      tenantId: 'org-a',
      actorId: 'portal-1',
      actorType: 'portal',
      objectType: 'assessment',
      objectId: 'asm-1',
    });
    expect(await deps.resolveActor(request({ uid: 'portal-1', portalAssessmentId: '' }))).toBeNull();
    expect(await deps.resolveActor(request({ uid: 'portal-1', portalAssessmentId: 'missing' }))).toBeNull();
  });

  it('stores a pending journal document under the entry id', async () => {
    const { db, created } = fakeDb({});
    const deps = liveAiProvenanceDeps(() => db, () => true);
    await deps.record({
      eventId: 'mat_abc',
      tenantId: 'org-a',
      eventType: AI_RESULT_EVENT,
      payload: { operation: 'generate' },
    });
    expect(created).toHaveLength(1);
    expect(created[0].path).toBe('audit_material_intents/mat_abc');
    expect(created[0].data).toMatchObject({ state: 'pending', eventId: 'mat_abc' });
  });
});

describe('#17 activity wording', () => {
  const item = (actorType: string) =>
    ({ eventType: AI_RESULT_EVENT, actorType, detail: {}, objectName: null }) as never;
  it('reads as a plain sentence', () => {
    expect(activityAction(item('user'))).toContain('AI-assisted result');
    expect(activityAction(item('portal'))).toContain('AI answer suggestions');
  });
});
