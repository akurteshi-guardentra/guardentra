import { describe, expect, it, vi } from 'vitest';
import {
  authorizePortalAi,
  handleArchiveEmptyAssessment,
  handleEvidenceDownload,
  handleOrgAttachmentDownload,
  handleOrgDecision,
  handlePortalSubmit,
  handlePortalValidate,
  HttpError,
  applyFirestoreAssessmentUpdate,
  encodeTrustMapKey,
  isFirestoreDeleteSentinel,
  requirePortalAssessment,
  toFirestoreAssessmentUpdate,
  type EvidenceDeps,
} from '../../server/lib/evidenceAccess';
import { clearDownloadTokenAtGeneration } from '../../server/lib/downloadToken';

/** Approve needs at least one question; an optional one adds no exception. */
const APPROVABLE_QUESTION = { id: 'q_optional', question: 'Anything to add?', required: false };

function mockRes() {
  const res: {
    statusCode: number;
    body: unknown;
    status: (n: number) => typeof res;
    json: (b: unknown) => typeof res;
  } = {
    statusCode: 200,
    body: null,
    status(n) {
      this.statusCode = n;
      return this;
    },
    json(b) {
      this.body = b;
      return this;
    },
  };
  return res;
}

function req(opts: {
  token?: string | null;
  body?: Record<string, unknown>;
  query?: Record<string, unknown>;
  disableDecisionDefaults?: boolean;
}) {
  const body = { ...(opts.body || {}) };
  const outcome = String(body.outcome || '');
  if (
    !opts.disableDecisionDefaults &&
    ['approved', 'conditional', 'remediate', 'rejected'].includes(outcome)
  ) {
    if (!Object.prototype.hasOwnProperty.call(body, 'residualRiskLevel')) {
      body.residualRiskLevel = 'Medium';
    }
    if (outcome === 'conditional' || outcome === 'remediate') {
      if (!Object.prototype.hasOwnProperty.call(body, 'remediationOwner')) {
        body.remediationOwner = 'Security Team';
      }
      if (!Object.prototype.hasOwnProperty.call(body, 'remediationDueAt')) {
        body.remediationDueAt = '2026-12-31';
      }
    }
  }
  return {
    headers: opts.token === null ? {} : { authorization: opts.token ? `Bearer ${opts.token}` : undefined },
    body,
    query: opts.query || {},
  } as any;
}

function deps(overrides: Partial<EvidenceDeps> = {}): EvidenceDeps {
  return {
    verifyIdToken: vi.fn(async (token: string) => {
      if (token === 'expired') {
        const err = new Error('expired');
        (err as { code?: string }).code = 'auth/id-token-expired';
        throw err;
      }
      if (token === 'malformed') throw new Error('Decoding Firebase ID token failed');
      if (token === 'org') return { uid: 'user-1', email: 'a@org.example' } as any;
      if (token === 'member') return { uid: 'user-member', email: 'm@org.example' } as any;
      if (token === 'portal-a') return { uid: 'portal_asmA', portalAssessmentId: 'asmA' } as any;
      if (token === 'portal-b') return { uid: 'portal_asmB', portalAssessmentId: 'asmB' } as any;
      if (token === 'no-claim') return { uid: 'user-2' } as any;
      throw new Error('unknown token');
    }),
    getAssessment: vi.fn(async (id: string) => {
      if (id === 'asmA') {
        return { organizationId: 'org1', portalOpen: true, status: 'In Progress' };
      }
      if (id === 'asmClosed') {
        return { organizationId: 'org1', portalOpen: false, status: 'Under Review' };
      }
      if (id === 'asmOtherOrg') {
        return { organizationId: 'org2', portalOpen: true };
      }
      return null;
    }),
    getUser: vi.fn(async (uid: string) => {
      if (uid === 'user-1') return { organizationId: 'org1', role: 'admin' };
      if (uid === 'user-member') return { organizationId: 'org1', role: 'member' };
      return null;
    }),
    getStorageMetadata: vi.fn(async (path: string) => {
      if (path === 'portal/asmA/missing.pdf') return null;
      if (path.startsWith('portal/asmA/')) {
        return { contentType: 'application/pdf', size: 1200, generation: '1' };
      }
      return { contentType: 'application/pdf', size: 1200, generation: '1' };
    }),
    clearDownloadToken: vi.fn(async () => undefined),
    writeTrustRecord: vi.fn(async (_id, storagePath, record) => ({ ...record, storagePath })),
    signReadUrl: vi.fn(async () => 'https://signed.example/tmp'),
    uploadsEnabled: vi.fn(async () => true),
    runAssessmentTransaction: vi.fn(async (_id, updater) => updater({
      organizationId: 'org1',
      portalOpen: false,
      questions: [],
      answers: {},
    })),
    ...overrides,
  };
}

describe('POST evidence-validate authorization', () => {
  const path = 'portal/asmA/a.pdf';

  it('rejects unauthenticated requests', async () => {
    const res = mockRes();
    await handlePortalValidate(req({ token: null, body: { assessmentId: 'asmA', storagePath: path } }), res as any, deps());
    expect(res.statusCode).toBe(401);
  });

  it('rejects malformed tokens', async () => {
    const res = mockRes();
    await handlePortalValidate(
      req({ token: 'malformed', body: { assessmentId: 'asmA', storagePath: path } }),
      res as any,
      deps()
    );
    expect(res.statusCode).toBe(401);
  });

  it('rejects expired tokens', async () => {
    const res = mockRes();
    await handlePortalValidate(
      req({ token: 'expired', body: { assessmentId: 'asmA', storagePath: path } }),
      res as any,
      deps()
    );
    expect(res.statusCode).toBe(401);
  });

  it('rejects ordinary organization tokens at the portal endpoint', async () => {
    const res = mockRes();
    await handlePortalValidate(
      req({ token: 'org', body: { assessmentId: 'asmA', storagePath: path } }),
      res as any,
      deps()
    );
    expect(res.statusCode).toBe(403);
  });

  it('rejects tokens without portalAssessmentId', async () => {
    const res = mockRes();
    await handlePortalValidate(
      req({ token: 'no-claim', body: { assessmentId: 'asmA', storagePath: path } }),
      res as any,
      deps()
    );
    expect(res.statusCode).toBe(403);
  });

  it('rejects portal token for A targeting assessment B', async () => {
    const res = mockRes();
    await handlePortalValidate(
      req({
        token: 'portal-a',
        body: { assessmentId: 'asmB', storagePath: 'portal/asmB/x.pdf' },
      }),
      res as any,
      deps()
    );
    expect(res.statusCode).toBe(403);
  });

  it('rejects a spoofed Storage path for another assessment', async () => {
    const res = mockRes();
    await handlePortalValidate(
      req({
        token: 'portal-a',
        body: { assessmentId: 'asmA', storagePath: 'portal/asmB/stolen.pdf' },
      }),
      res as any,
      deps()
    );
    expect(res.statusCode).toBe(400);
  });

  it('rejects a nonexistent Storage object', async () => {
    const res = mockRes();
    await handlePortalValidate(
      req({
        token: 'portal-a',
        body: { assessmentId: 'asmA', storagePath: 'portal/asmA/missing.pdf' },
      }),
      res as any,
      deps()
    );
    expect(res.statusCode).toBe(404);
  });

  it('ignores client metadata and forged clean status; records scan_pending not clean', async () => {
    const d = deps();
    const res = mockRes();
    await handlePortalValidate(
      req({
        token: 'portal-a',
        body: {
          assessmentId: 'asmA',
          storagePath: path,
          contentType: 'application/octet-stream',
          sizeBytes: 1,
          scanStatus: 'clean',
          state: 'clean',
        },
      }),
      res as any,
      d
    );
    expect(res.statusCode).toBe(200);
    expect((res.body as { state?: string }).state).toBe('scan_pending');
    expect((res.body as { state?: string }).state).not.toBe('clean');
    expect(d.writeTrustRecord).toHaveBeenCalled();
    const written = (d.writeTrustRecord as any).mock.calls[0][2];
    // #436 B4: the portal session is passed on as the actor of the journal entry.
    expect((d.writeTrustRecord as any).mock.calls[0][3]).toBe('portal_asmA');
    expect(written.contentType).toBe('application/pdf');
    expect(written.sizeBytes).toBe(1200);
    expect(written.state).toBe('scan_pending');
    expect(d.clearDownloadToken).toHaveBeenCalledWith(path, '1');
    const clearOrder = (d.clearDownloadToken as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0];
    const writeOrder = (d.writeTrustRecord as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0];
    expect(clearOrder).toBeLessThan(writeOrder);
  });

  it('fails closed when the observed generation cannot be pinned', async () => {
    const d = deps({
      getStorageMetadata: vi.fn(async () => ({ contentType: 'application/pdf', size: 1200 })),
    });
    const res = mockRes();
    await handlePortalValidate(
      req({ token: 'portal-a', body: { assessmentId: 'asmA', storagePath: path } }),
      res as any,
      d,
    );
    expect(res.statusCode).toBe(409);
    expect(d.clearDownloadToken).not.toHaveBeenCalled();
    expect(d.writeTrustRecord).not.toHaveBeenCalled();
  });

  it('fails closed when download-token removal errors and does not record trust', async () => {
    const d = deps({
      clearDownloadToken: vi.fn(async () => {
        throw new Error('metadata precondition failed');
      }),
    });
    const res = mockRes();
    await handlePortalValidate(
      req({ token: 'portal-a', body: { assessmentId: 'asmA', storagePath: path } }),
      res as any,
      d,
    );
    expect(res.statusCode).toBe(503);
    expect(d.writeTrustRecord).not.toHaveBeenCalled();
  });

  it('returns 503 and writes no trust when readback still has the token key', async () => {
    const d = deps({
      clearDownloadToken: vi.fn(async (_storagePath: string, generation: string) => {
        await clearDownloadTokenAtGeneration({
          setMetadata: async () => [{ generation, metadata: { note: 'keep' } }],
          getMetadata: async () => [{
            generation,
            metadata: { note: 'keep', firebaseStorageDownloadTokens: 'synthetic-retained' },
          }],
        }, generation);
      }),
    });
    const res = mockRes();
    await handlePortalValidate(
      req({ token: 'portal-a', body: { assessmentId: 'asmA', storagePath: path } }),
      res as any,
      d,
    );
    expect(res.statusCode).toBe(503);
    expect(d.writeTrustRecord).not.toHaveBeenCalled();
  });

  it('rejects validation after the portal is closed', async () => {
    const d = deps({
      getAssessment: vi.fn(async () => ({ organizationId: 'org1', portalOpen: false })),
    });
    const res = mockRes();
    await handlePortalValidate(
      req({ token: 'portal-a', body: { assessmentId: 'asmA', storagePath: path } }),
      res as any,
      d
    );
    expect(res.statusCode).toBe(403);
  });
});

describe('#158 durable portal submit', () => {
  it('rejects organization tokens at the portal submit endpoint', async () => {
    const res = mockRes();
    await handlePortalSubmit(
      req({
        token: 'org',
        body: {
          assessmentId: 'asmA',
          answers: {},
          comments: {},
          evidenceByQuestion: {},
          attestations: { accuracy: true, authority: true, attestedByName: 'Vendor User' },
        },
      }),
      res as any,
      deps()
    );
    expect(res.statusCode).toBe(403);
  });

  it('requires both attestations and an attested name before any transaction', async () => {
    const d = deps();
    const res = mockRes();
    await handlePortalSubmit(
      req({
        token: 'portal-a',
        body: {
          assessmentId: 'asmA',
          answers: {},
          comments: {},
          evidenceByQuestion: {},
          attestations: { accuracy: true, authority: false, attestedByName: '' },
        },
      }),
      res as any,
      d
    );
    expect(res.statusCode).toBe(400);
    expect(d.runAssessmentTransaction).not.toHaveBeenCalled();
  });

  it('rejects submission when required questions are unanswered', async () => {
    const d = deps({
      runAssessmentTransaction: vi.fn(async (_id, updater) =>
        updater({
          organizationId: 'org1',
          vendorId: 'vendor-1',
          portalOpen: true,
          status: 'In Progress',
          questions: [
            {
              id: 'q1',
              controlKey: 'q1',
              category: 'Access Control',
              question: 'MFA?',
              type: 'yesno',
              options: ['Yes', 'No'],
              required: true,
            },
          ],
          sentAt: '2026-10-07T10:00:00.000Z',
        })
      ),
    });
    const res = mockRes();
    await handlePortalSubmit(
      req({
        token: 'portal-a',
        body: {
          assessmentId: 'asmA',
          answers: {},
          comments: {},
          evidenceByQuestion: {},
          attestations: { accuracy: true, authority: true, attestedByName: 'Vendor User' },
        },
      }),
      res as any,
      d
    );
    expect(res.statusCode).toBe(400);
  });

  it('commits submission with a deterministic assessment.submitted audit intent', async () => {
    const intents: Array<Record<string, any>> = [];
    const d = deps({
      runAssessmentTransaction: vi.fn(
        async (_id, updater, auditFactory, skipProductWriteWhen, prepareRelatedWrites) => {
          const current = {
            organizationId: 'org1',
            vendorId: 'vendor-1',
            portalOpen: true,
            status: 'In Progress',
            sentAt: '2026-10-07T10:00:00.000Z',
            questions: [
              {
                id: 'q1',
                controlKey: 'q1',
                category: 'Access Control',
                question: 'MFA?',
                type: 'yesno',
                options: ['Yes', 'No'],
                required: true,
              },
            ],
          };
          const patch = await updater(current);
          expect(skipProductWriteWhen?.(current, patch)).toBe(false);
          const first = auditFactory?.(current, patch);
          const second = auditFactory?.(current, patch);
          expect(first?.eventId).toBe(second?.eventId);
          if (first) intents.push(first as Record<string, any>);

          const vendorSet = vi.fn();
          const vendorRef = { id: 'vendor-1' } as any;
          const tx = {
            get: vi.fn(async () => ({
              exists: true,
              data: () => ({ organizationId: 'org1' }),
            })),
            set: vendorSet,
          } as any;
          const db = {
            collection: vi.fn(() => ({
              doc: vi.fn(() => vendorRef),
            })),
          } as any;
          const commitRelated = await prepareRelatedWrites?.(tx, db, current, patch);
          commitRelated?.();
          expect(tx.get).toHaveBeenCalledWith(vendorRef);
          expect(vendorSet).toHaveBeenCalledWith(
            vendorRef,
            { assessmentStatus: 'Under Review', updatedAt: expect.any(String) },
            { merge: true },
          );

          return patch;
        }
      ),
    });
    const res = mockRes();
    await handlePortalSubmit(
      req({
        token: 'portal-a',
        body: {
          assessmentId: 'asmA',
          answers: { q1: 'Yes' },
          comments: {},
          evidenceByQuestion: {},
          attestations: { accuracy: true, authority: true, attestedByName: 'Vendor User' },
          answerProposals: {},
        },
      }),
      res as any,
      d
    );

    expect(res.statusCode).toBe(200);
    expect((res.body as { deduplicated?: boolean }).deduplicated).toBe(false);
    expect(intents).toHaveLength(1);
    expect(intents[0]).toMatchObject({
      tenantId: 'org1',
      eventType: 'assessment.submitted',
      actorId: 'portal_asmA',
      actorType: 'portal',
      objectType: 'assessment',
      objectId: 'asmA',
    });
    // #436 B4: the entry says how many files came with the submission.
    expect(intents[0].payload).toEqual({
      vendorId: 'vendor-1',
      questionCount: 1,
      attestedByNamePresent: true,
      evidenceFileCount: 0,
      evidenceQuestionCount: 0,
    });
    expect(String(intents[0].eventId)).toMatch(/^mat_[a-f0-9]{64}$/);
  });

  it('fails closed if the assessment vendor tenant binding is invalid', async () => {
    const d = deps({
      runAssessmentTransaction: vi.fn(
        async (_id, updater, _auditFactory, _skipProductWriteWhen, prepareRelatedWrites) => {
          const current = {
            organizationId: 'org1',
            vendorId: 'vendor-1',
            portalOpen: true,
            status: 'In Progress',
            sentAt: '2026-10-07T10:00:00.000Z',
            questions: [
              {
                id: 'q1',
                controlKey: 'q1',
                category: 'Access Control',
                question: 'MFA?',
                type: 'yesno',
                options: ['Yes', 'No'],
                required: true,
              },
            ],
          };
          const patch = await updater(current);
          const vendorRef = { id: 'vendor-1' } as any;
          const tx = {
            get: vi.fn(async () => ({
              exists: true,
              data: () => ({ organizationId: 'org2' }),
            })),
            set: vi.fn(),
          } as any;
          const db = {
            collection: vi.fn(() => ({
              doc: vi.fn(() => vendorRef),
            })),
          } as any;
          await prepareRelatedWrites?.(tx, db, current, patch);
          return patch;
        }
      ),
    });

    const res = mockRes();
    await handlePortalSubmit(
      req({
        token: 'portal-a',
        body: {
          assessmentId: 'asmA',
          answers: { q1: 'Yes' },
          comments: {},
          evidenceByQuestion: {},
          attestations: { accuracy: true, authority: true, attestedByName: 'Vendor User' },
          answerProposals: {},
        },
      }),
      res as any,
      d
    );

    expect(res.statusCode).toBe(403);
  });

  it('treats a retry of an already-submitted assessment as a product no-op', async () => {
    let skip = false;
    const d = deps({
      runAssessmentTransaction: vi.fn(
        async (_id, updater, auditFactory, skipProductWriteWhen, prepareRelatedWrites) => {
          const current = {
            organizationId: 'org1',
            vendorId: 'vendor-1',
            portalOpen: false,
            status: 'Under Review',
            sentAt: '2026-10-07T10:00:00.000Z',
            completedAt: '2026-10-07T12:00:00.000Z',
            submittedSnapshot: {
              submittedAt: '2026-10-07T12:00:00.000Z',
              answers: { q1: 'Yes' },
            },
            questions: [],
          };
          const patch = await updater(current);
          skip = Boolean(skipProductWriteWhen?.(current, patch));
          const audit = auditFactory?.(current, patch);
          expect(audit?.createdAt).toBe('2026-10-07T12:00:00.000Z');

          const vendorSet = vi.fn();
          const vendorRef = { id: 'vendor-1' } as any;
          const tx = {
            get: vi.fn(async () => ({
              exists: true,
              data: () => ({ organizationId: 'org1' }),
            })),
            set: vendorSet,
          } as any;
          const db = {
            collection: vi.fn(() => ({
              doc: vi.fn(() => vendorRef),
            })),
          } as any;
          const commitRelated = await prepareRelatedWrites?.(tx, db, current, patch);
          commitRelated?.();
          expect(vendorSet).not.toHaveBeenCalled();

          return patch;
        }
      ),
    });
    const res = mockRes();
    await handlePortalSubmit(
      req({
        token: 'portal-a',
        body: {
          assessmentId: 'asmA',
          answers: { q1: 'Yes' },
          comments: {},
          evidenceByQuestion: {},
          attestations: { accuracy: true, authority: true, attestedByName: 'Vendor User' },
        },
      }),
      res as any,
      d
    );

    expect(res.statusCode).toBe(200);
    expect((res.body as { deduplicated?: boolean }).deduplicated).toBe(true);
    expect(skip).toBe(true);
  });

  it('uses the retried snapshot instead of an earlier attempt when deciding the vendor write', async () => {
    const vendorWrites: Array<Record<string, unknown>> = [];
    const d = deps({
      runAssessmentTransaction: vi.fn(
        async (_id, updater, _auditFactory, skipProductWriteWhen, prepareRelatedWrites) => {
          const open = {
            organizationId: 'org1',
            vendorId: 'vendor-1',
            portalOpen: true,
            status: 'In Progress',
            sentAt: '2026-10-07T10:00:00.000Z',
            questions: [
              {
                id: 'q1',
                controlKey: 'q1',
                category: 'Access Control',
                question: 'MFA?',
                type: 'yesno',
                options: ['Yes', 'No'],
                required: true,
              },
            ],
          };
          const completed = {
            ...open,
            portalOpen: false,
            status: 'Completed',
            submittedSnapshot: {
              submittedAt: '2026-10-07T12:00:00.000Z',
              answers: { q1: 'Yes' },
            },
          };
          const vendorRef = { id: 'vendor-1' } as any;
          const db = {
            collection: vi.fn(() => ({
              doc: vi.fn(() => vendorRef),
            })),
          } as any;
          let committed: Record<string, unknown> = {};
          for (const current of [open, completed]) {
            const patch = await updater(current);
            const vendorSet = vi.fn((_ref, data) => {
              vendorWrites.push(data);
            });
            const tx = {
              get: vi.fn(async () => ({
                exists: true,
                data: () => ({ organizationId: 'org1', assessmentStatus: 'Completed' }),
              })),
              set: vendorSet,
            } as any;
            expect(skipProductWriteWhen?.(current, patch)).toBe(current === completed);
            const commitRelated = await prepareRelatedWrites?.(tx, db, current, patch);
            if (current === completed) {
              commitRelated?.();
              committed = patch;
            }
          }
          return committed;
        }
      ),
    });

    const res = mockRes();
    await handlePortalSubmit(
      req({
        token: 'portal-a',
        body: {
          assessmentId: 'asmA',
          answers: { q1: 'Yes' },
          comments: {},
          evidenceByQuestion: {},
          attestations: { accuracy: true, authority: true, attestedByName: 'Vendor User' },
        },
      }),
      res as any,
      d
    );

    expect(res.statusCode).toBe(200);
    expect((res.body as { deduplicated?: boolean }).deduplicated).toBe(true);
    expect(vendorWrites).toEqual([]);
  });

  const answeredQuestion = {
    id: 'q1',
    controlKey: 'q1',
    category: 'Access Control',
    question: 'MFA?',
    type: 'yesno',
    options: ['Yes', 'No'],
    required: true,
  };
  const submitBody = {
    assessmentId: 'asmA',
    answers: { q1: 'Yes' },
    comments: {},
    evidenceByQuestion: {},
    attestations: { accuracy: true, authority: true, attestedByName: 'Vendor User' },
  };

  it.each(['approved', 'conditional', 'rejected'] as const)(
    'refuses a portal resubmit when the recorded decision is %s',
    async (outcome) => {
      let wrote = false;
      const d = deps({
        runAssessmentTransaction: vi.fn(async (_id, updater) => {
          const patch = await updater({
            organizationId: 'org1',
            vendorId: 'vendor-1',
            portalOpen: true,
            status: 'In Progress',
            decisionOutcome: outcome,
            decidedAt: '2026-08-20T12:00:00.000Z',
            questions: [answeredQuestion],
            sentAt: '2026-10-07T10:00:00.000Z',
            answers: { q1: 'Frozen' },
            comments: { q1: 'Frozen' },
            evidenceByQuestion: { q1: [{ name: 'frozen.pdf' }] },
          });
          wrote = true;
          return patch;
        }),
      });
      const res = mockRes();
      await handlePortalSubmit(req({ token: 'portal-a', body: submitBody }), res as any, d);
      expect(res.statusCode).toBe(409);
      expect((res.body as { error?: string }).error).toBe('A terminal decision already exists');
      expect(wrote).toBe(false);
    },
  );

  it('still accepts a portal submit after a nonterminal remediate decision', async () => {
    const d = deps({
      runAssessmentTransaction: vi.fn(async (_id, updater) =>
        updater({
          organizationId: 'org1',
          vendorId: 'vendor-1',
          portalOpen: true,
          status: 'In Progress',
          decisionOutcome: 'remediate',
          decidedAt: '2026-08-20T12:00:00.000Z',
          questions: [answeredQuestion],
          sentAt: '2026-10-07T10:00:00.000Z',
          completedAt: '2026-08-19T12:00:00.000Z',
          submittedSnapshot: { answers: { q1: 'No' }, submittedAt: '2026-08-19T12:00:00.000Z' },
        }),
      ),
    });
    const res = mockRes();
    await handlePortalSubmit(req({ token: 'portal-a', body: submitBody }), res as any, d);
    expect(res.statusCode).toBe(200);
    expect((res.body as { deduplicated?: boolean }).deduplicated).toBe(false);
  });

  it('does not treat decidedAt alone as a terminal resubmit lock', async () => {
    const d = deps({
      runAssessmentTransaction: vi.fn(async (_id, updater) =>
        updater({
          organizationId: 'org1',
          vendorId: 'vendor-1',
          portalOpen: true,
          status: 'In Progress',
          decidedAt: '2026-08-20T12:00:00.000Z',
          questions: [answeredQuestion],
          sentAt: '2026-10-07T10:00:00.000Z',
        }),
      ),
    });
    const res = mockRes();
    await handlePortalSubmit(req({ token: 'portal-a', body: submitBody }), res as any, d);
    expect(res.statusCode).toBe(200);
    expect((res.body as { deduplicated?: boolean }).deduplicated).toBe(false);
  });
});

describe('evidence download', () => {
  it('rejects unauthorized org downloads', async () => {
    const res = mockRes();
    await handleEvidenceDownload(
      req({ token: null, query: { assessmentId: 'asmA', storagePath: 'portal/asmA/a.pdf' } }),
      res as any,
      deps(),
      'org'
    );
    expect(res.statusCode).toBe(401);
  });

  it('rejects an unclaimed invite seat before signing a download', async () => {
    const d = deps({
      getUser: vi.fn(async () => ({ organizationId: 'org1', role: 'admin', seatCountApplied: false })),
    });
    const res = mockRes();
    await handleEvidenceDownload(
      req({
        token: 'org',
        query: { assessmentId: 'asmA', storagePath: 'portal/asmA/a.pdf' },
      }),
      res as any,
      d,
      'org'
    );
    expect(res.statusCode).toBe(403);
    expect((res.body as { error?: string }).error).toBe('Invite seat is not claimed.');
    expect(d.signReadUrl).not.toHaveBeenCalled();
  });

  it('rejects cross-tenant org downloads', async () => {
    const res = mockRes();
    await handleEvidenceDownload(
      req({
        token: 'org',
        query: { assessmentId: 'asmOtherOrg', storagePath: 'portal/asmOtherOrg/a.pdf' },
      }),
      res as any,
      deps(),
      'org'
    );
    expect(res.statusCode).toBe(403);
  });

  it('rejects portal download of another assessment', async () => {
    const res = mockRes();
    await handleEvidenceDownload(
      req({
        token: 'portal-b',
        query: { assessmentId: 'asmA', storagePath: 'portal/asmA/a.pdf' },
      }),
      res as any,
      deps(),
      'portal'
    );
    expect(res.statusCode).toBe(403);
  });

  function portalTrustAssessment(record?: Record<string, unknown>, extra: Record<string, unknown> = {}) {
    return {
      organizationId: 'org1',
      portalOpen: true,
      status: 'In Progress',
      ...(record
        ? { evidenceTrustByStoragePath: { [encodeTrustMapKey('portal/asmA/a.pdf')]: record } }
        : {}),
      ...extra,
    };
  }

  async function portalDownload(assessment: Record<string, unknown>, token = 'portal-a') {
    const d = deps({ getAssessment: vi.fn(async () => assessment) });
    const res = mockRes();
    await handleEvidenceDownload(
      req({
        token,
        query: { assessmentId: 'asmA', storagePath: 'portal/asmA/a.pdf', generation: '9999' },
      }),
      res as any,
      d,
      'portal'
    );
    return { res, d };
  }

  it('refuses portal self-download of a file with no trust record (F1 fail-closed)', async () => {
    const { res, d } = await portalDownload(portalTrustAssessment());
    expect(res.statusCode).toBe(403);
    expect((res.body as { error?: string }).error).toMatch(/malware scan marks it clean/);
    expect(d.signReadUrl).not.toHaveBeenCalled();
  });

  it.each(['scan_pending', 'validated', 'uploaded', 'scan_failed', 'unknown'])(
    'refuses portal self-download while the live generation is %s',
    async (state) => {
      const { res, d } = await portalDownload(
        portalTrustAssessment({ state, storagePath: 'portal/asmA/a.pdf', generation: '1' })
      );
      expect(res.statusCode).toBe(403);
      expect(d.signReadUrl).not.toHaveBeenCalled();
    }
  );

  it('refuses portal self-download when the clean record is for an older generation', async () => {
    const { res, d } = await portalDownload(
      portalTrustAssessment({ state: 'clean', storagePath: 'portal/asmA/a.pdf', generation: '0' })
    );
    expect(res.statusCode).toBe(403);
    expect(d.signReadUrl).not.toHaveBeenCalled();
  });

  it('refuses portal self-download when the clean record names a different object', async () => {
    const { res, d } = await portalDownload(
      portalTrustAssessment({ state: 'clean', storagePath: 'portal/asmA/other.pdf', generation: '1' })
    );
    expect(res.statusCode).toBe(403);
    expect(d.signReadUrl).not.toHaveBeenCalled();
  });

  it('allows portal self-download of a file recorded clean at the live generation', async () => {
    const { res, d } = await portalDownload(
      portalTrustAssessment({ state: 'clean', storagePath: 'portal/asmA/a.pdf', generation: '1' })
    );
    expect(res.statusCode).toBe(200);
    expect(d.signReadUrl).toHaveBeenCalledWith('portal/asmA/a.pdf', '1');
  });

  it('keeps tenant isolation for clean files: another portal session is refused', async () => {
    const { res, d } = await portalDownload(
      portalTrustAssessment({ state: 'clean', storagePath: 'portal/asmA/a.pdf', generation: '1' }),
      'portal-b'
    );
    expect(res.statusCode).toBe(403);
    expect(d.signReadUrl).not.toHaveBeenCalled();
  });

  it('refuses a clean portal download once the portal is closed', async () => {
    const { res, d } = await portalDownload(
      portalTrustAssessment(
        { state: 'clean', storagePath: 'portal/asmA/a.pdf', generation: '1' },
        { portalOpen: false }
      )
    );
    expect(res.statusCode).toBe(403);
    expect(d.signReadUrl).not.toHaveBeenCalled();
  });

  it('refuses portal self-download of a file quarantined at the live generation', async () => {
    const d = deps({
      getAssessment: vi.fn(async () => ({
        organizationId: 'org1',
        portalOpen: true,
        status: 'In Progress',
        evidenceTrustByStoragePath: {
          [encodeTrustMapKey('portal/asmA/a.pdf')]: {
            state: 'quarantined',
            storagePath: 'portal/asmA/a.pdf',
            generation: '1',
            updatedAt: '2026-10-30T18:03:47.863Z',
          },
        },
      })),
    });
    const res = mockRes();
    await handleEvidenceDownload(
      req({ token: 'portal-a', query: { assessmentId: 'asmA', storagePath: 'portal/asmA/a.pdf' } }),
      res as any,
      d,
      'portal'
    );
    expect(res.statusCode).toBe(403);
    expect(d.signReadUrl).not.toHaveBeenCalled();
  });

  it('refuses portal self-download when only an older generation was quarantined and the live one is unscanned', async () => {
    const { res, d } = await portalDownload(
      portalTrustAssessment({ state: 'quarantined', storagePath: 'portal/asmA/a.pdf', generation: '0' })
    );
    expect(res.statusCode).toBe(403);
    expect(d.signReadUrl).not.toHaveBeenCalled();
  });

  it('does not treat portal self-download as a reviewer bypass', async () => {
    const res = mockRes();
    await handleEvidenceDownload(
      req({
        token: 'portal-a',
        query: { assessmentId: 'asmA', storagePath: 'portal/asmA/a.pdf' },
      }),
      res as any,
      deps(),
      'org'
    );
    expect(res.statusCode).toBe(403);
  });

  it('rejects a download when metadata has no generation', async () => {
    const d = deps({
      getStorageMetadata: vi.fn(async () => ({ contentType: 'application/pdf', size: 10 })),
    });
    const res = mockRes();
    await handleEvidenceDownload(
      req({
        token: 'portal-a',
        query: { assessmentId: 'asmA', storagePath: 'portal/asmA/a.pdf', generation: '1001' },
      }),
      res as any,
      d,
      'portal'
    );
    expect(res.statusCode).toBe(409);
    expect(d.signReadUrl).not.toHaveBeenCalled();
  });

  it('rejects reviewer download unless the trust map is authoritative clean', async () => {
    const res = mockRes();
    await handleEvidenceDownload(
      req({
        token: 'org',
        query: { assessmentId: 'asmA', storagePath: 'portal/asmA/a.pdf' },
      }),
      res as any,
      deps(),
      'org'
    );
    expect(res.statusCode).toBe(403);
  });

  it('signs a reviewer URL only for authoritative clean evidence matching path and generation', async () => {
    const d = deps({
      getAssessment: vi.fn(async () => ({
        organizationId: 'org1',
        portalOpen: false,
        evidenceTrustByStoragePath: {
          [encodeURIComponent('portal/asmA/a.pdf').replace(/\./g, '%2E')]: {
            state: 'clean',
            storagePath: 'portal/asmA/a.pdf',
            generation: '1',
            updatedAt: 't',
          },
        },
      })),
    });
    const res = mockRes();
    await handleEvidenceDownload(
      req({
        token: 'org',
        query: { assessmentId: 'asmA', storagePath: 'portal/asmA/a.pdf' },
      }),
      res as any,
      d,
      'org'
    );
    expect(res.statusCode).toBe(200);
    expect((res.body as { url?: string }).url).toBe('https://signed.example/tmp');
    expect(d.signReadUrl).toHaveBeenCalledWith('portal/asmA/a.pdf', '1');
  });

  it('rejects reviewer download when the clean record generation is stale', async () => {
    const d = deps({
      getAssessment: vi.fn(async () => ({
        organizationId: 'org1',
        evidenceTrustByStoragePath: {
          [encodeURIComponent('portal/asmA/a.pdf').replace(/\./g, '%2E')]: {
            state: 'clean',
            storagePath: 'portal/asmA/a.pdf',
            generation: '99',
            updatedAt: 't',
          },
        },
      })),
    });
    const res = mockRes();
    await handleEvidenceDownload(
      req({
        token: 'org',
        query: { assessmentId: 'asmA', storagePath: 'portal/asmA/a.pdf' },
      }),
      res as any,
      d,
      'org'
    );
    expect(res.statusCode).toBe(403);
    expect(d.signReadUrl).not.toHaveBeenCalled();
  });

  it('rejects reviewer download when the trust record path does not match', async () => {
    const d = deps({
      getAssessment: vi.fn(async () => ({
        organizationId: 'org1',
        evidenceTrustByStoragePath: {
          [encodeURIComponent('portal/asmA/a.pdf').replace(/\./g, '%2E')]: {
            state: 'clean',
            storagePath: 'portal/asmA/other.pdf',
            generation: '1',
            updatedAt: 't',
          },
        },
      })),
    });
    const res = mockRes();
    await handleEvidenceDownload(
      req({
        token: 'org',
        query: { assessmentId: 'asmA', storagePath: 'portal/asmA/a.pdf' },
      }),
      res as any,
      d,
      'org'
    );
    expect(res.statusCode).toBe(403);
  });
});

describe('organization attachments', () => {
  const attach = 'orgs/org1/vendors/v1/attachments/pack.pdf';

  it('rejects unauthenticated attachment downloads', async () => {
    const res = mockRes();
    await handleOrgAttachmentDownload(
      req({ token: null, query: { orgId: 'org1', vendorId: 'v1', storagePath: attach } }),
      res as any,
      deps()
    );
    expect(res.statusCode).toBe(401);
  });

  it('rejects an unclaimed invite seat on attachment downloads', async () => {
    const d = deps({
      getUser: vi.fn(async () => ({ organizationId: 'org1', role: 'admin', seatCountApplied: false })),
    });
    const res = mockRes();
    await handleOrgAttachmentDownload(
      req({
        token: 'org',
        query: { orgId: 'org1', vendorId: 'v1', storagePath: attach },
      }),
      res as any,
      d
    );
    expect(res.statusCode).toBe(403);
    expect((res.body as { error?: string }).error).toBe('Invite seat is not claimed.');
    expect(d.signReadUrl).not.toHaveBeenCalled();
  });

  it('rejects cross-tenant attachment downloads', async () => {
    const res = mockRes();
    await handleOrgAttachmentDownload(
      req({
        token: 'org',
        query: { orgId: 'org2', vendorId: 'v1', storagePath: 'orgs/org2/vendors/v1/attachments/pack.pdf' },
      }),
      res as any,
      deps()
    );
    expect(res.statusCode).toBe(403);
  });

  it('allows same-tenant attachment downloads', async () => {
    const d = deps();
    const res = mockRes();
    await handleOrgAttachmentDownload(
      req({
        token: 'org',
        query: { orgId: 'org1', vendorId: 'v1', storagePath: attach, generation: '9999' },
      }),
      res as any,
      d
    );
    expect(res.statusCode).toBe(200);
    expect(d.signReadUrl).toHaveBeenCalledWith(attach, '1');
  });
});

describe('portal AI token binding', () => {
  it('accepts a matching portal token and rejects org, missing, and mismatched claims', async () => {
    await expect(
      authorizePortalAi({ uid: 'p', portalAssessmentId: 'asmA' } as any, 'asmA')
    ).resolves.toBeUndefined();
    await expect(requirePortalAssessment({ uid: 'user-1' } as any, 'asmA')).rejects.toMatchObject({
      status: 403,
    });
    await expect(authorizePortalAi({ uid: 'user-1' } as any, 'asmA')).rejects.toMatchObject({
      status: 403,
    });
    await expect(authorizePortalAi({ uid: 'p' } as any, 'asmA')).rejects.toMatchObject({
      status: 403,
    });
    await expect(
      authorizePortalAi({ uid: 'p', portalAssessmentId: 'asmA' } as any, 'asmB')
    ).rejects.toMatchObject({ status: 403 });
  });
});

describe('org decisions', () => {
  it('rejects a portal session on the organization decision route', async () => {
    const res = mockRes();
    await handleOrgDecision(
      req({
        token: 'portal-a',
        body: {
          assessmentId: 'asmA',
          outcome: 'conditional',
          decisionNotes: 'Needs a follow-up',
          remediationOwner: 'Owner',
          remediationDueAt: '2026-11-01',
          residualRiskLevel: 'Medium',
        },
      }),
      res as any,
      deps(),
    );
    expect(res.statusCode).toBe(403);
  });

  it('rejects missing outcomes', async () => {
    const res = mockRes();
    await handleOrgDecision(
      req({ token: 'org', body: { assessmentId: 'asmA' } }),
      res as any,
      deps()
    );
    expect(res.statusCode).toBe(400);
  });

  it('rejects unknown outcomes', async () => {
    const res = mockRes();
    await handleOrgDecision(
      req({ token: 'org', body: { assessmentId: 'asmA', outcome: 'ship-it' } }),
      res as any,
      deps()
    );
    expect(res.statusCode).toBe(400);
  });

  it('rejects a decision without residual risk evidence', async () => {
    const res = mockRes();
    await handleOrgDecision(
      req({
        token: 'org',
        body: { assessmentId: 'asmA', outcome: 'approved' },
        disableDecisionDefaults: true,
      }),
      res as any,
      deps()
    );
    expect(res.statusCode).toBe(400);
  });

  it('rejects conditional/remediate without structured accountability', async () => {
    const missingOwner = mockRes();
    await handleOrgDecision(
      req({
        token: 'org',
        body: {
          assessmentId: 'asmA',
          outcome: 'remediate',
          decisionNotes: 'fix SSO',
          residualRiskLevel: 'High',
          remediationDueAt: '2026-12-31',
        },
        disableDecisionDefaults: true,
      }),
      missingOwner as any,
      deps()
    );
    expect(missingOwner.statusCode).toBe(400);

    const missingDue = mockRes();
    await handleOrgDecision(
      req({
        token: 'org',
        body: {
          assessmentId: 'asmA',
          outcome: 'conditional',
          decisionNotes: 'condition',
          residualRiskLevel: 'Medium',
          remediationOwner: 'Security Team',
        },
        disableDecisionDefaults: true,
      }),
      missingDue as any,
      deps()
    );
    expect(missingDue.statusCode).toBe(400);
  });

  it('rejects remediate without required notes', async () => {
    const res = mockRes();
    await handleOrgDecision(
      req({ token: 'org', body: { assessmentId: 'asmA', outcome: 'remediate' } }),
      res as any,
      deps()
    );
    expect(res.statusCode).toBe(400);
  });

  function transactionalStore(initial: Record<string, unknown> = {}) {
    const store: Record<string, unknown> = {
      organizationId: 'org1',
      questions: [APPROVABLE_QUESTION],
      answers: {},
      // Existing decision tests assume an assessment the UI would already allow.
      status: 'Under Review',
      ...initial,
    };
    const d = deps({
      runAssessmentTransaction: vi.fn(async (_id, updater) => {
        const patch = await updater({ ...store });
        const next = applyFirestoreAssessmentUpdate(store, patch);
        for (const key of Object.keys(store)) {
          if (!(key in next)) delete store[key];
        }
        Object.assign(store, next);
        return patch;
      }),
    });
    return { store, d };
  }

  it('couples the decision transaction to a deterministic durable audit intent', async () => {
    const intents: Array<Record<string, any>> = [];
    const d = deps({
      runAssessmentTransaction: vi.fn(async (_id, updater, auditFactory) => {
        const current = {
          organizationId: 'org1',
          questions: [APPROVABLE_QUESTION],
          answers: {},
          status: 'Under Review',
          submittedSnapshot: { submittedAt: '2026-10-07T12:00:00.000Z' },
        };
        const patch = await updater(current);
        const first = auditFactory?.(current, patch);
        const second = auditFactory?.(current, patch);
        expect(first?.eventId).toBe(second?.eventId);
        if (first) intents.push(first as Record<string, any>);
        return patch;
      }),
    });

    const res = mockRes();
    await handleOrgDecision(
      req({ token: 'org', body: { assessmentId: 'asmA', outcome: 'approved' } }),
      res as any,
      d
    );

    expect(res.statusCode).toBe(200);
    expect(intents).toHaveLength(1);
    expect(intents[0]).toMatchObject({
      tenantId: 'org1',
      eventType: 'decision.finalized',
      actorId: 'user-1',
      objectType: 'assessment',
      objectId: 'asmA',
    });
    expect(String(intents[0].eventId)).toMatch(/^mat_[a-f0-9]{64}$/);
    expect(intents[0].payload).toMatchObject({
      outcome: 'approved',
      residualRiskLevel: 'Medium',
      remediationRequired: false,
    });
  });

  it('accepts remediate without treating decidedAt as a terminal lock', async () => {
    const { store, d } = transactionalStore();
    const res = mockRes();
    await handleOrgDecision(
      req({
        token: 'org',
        body: { assessmentId: 'asmA', outcome: 'remediate', decisionNotes: 'fix SSO' },
      }),
      res as any,
      d
    );
    expect(res.statusCode).toBe(200);
    expect(store.decisionOutcome).toBe('remediate');
    expect(store.decidedAt).toBeTruthy();
    expect(store.portalOpen).toBe(true);
    expect(store.remediationOwner).toBe('Security Team');
    expect(String(store.remediationDueAt)).toContain('2026-12-31');
    expect(store.residualRiskLevel).toBe('Medium');
  });

  it('allows one terminal decision after remediate, correction reopen, and resubmission', async () => {
    const { store, d } = transactionalStore();
    const rem = mockRes();
    await handleOrgDecision(
      req({
        token: 'org',
        body: { assessmentId: 'asmA', outcome: 'remediate', decisionNotes: 'fix SSO' },
      }),
      rem as any,
      d
    );
    expect(rem.statusCode).toBe(200);

    Object.assign(store, {
      portalOpen: true,
      status: 'In Progress',
      correctionReopenedAt: '2026-08-15T13:00:00.000Z',
      submittedSnapshot: { answers: { q1: 'No' } },
    });
    Object.assign(store, {
      status: 'Under Review',
      portalOpen: false,
      answers: { q1: 'Yes' },
    });

    const approved = mockRes();
    await handleOrgDecision(
      req({ token: 'org', body: { assessmentId: 'asmA', outcome: 'approved' } }),
      approved as any,
      d
    );
    expect(approved.statusCode).toBe(200);
    expect(store.decisionOutcome).toBe('approved');
    expect(store.decisionNotes).toBeUndefined();
    expect(store.submittedSnapshot).toEqual({ answers: { q1: 'No' } });
  });

  it('clears remediate notes on a later no-notes rejected or approved decision', async () => {
    const rejectedCase = transactionalStore();
    const rem = mockRes();
    await handleOrgDecision(
      req({
        token: 'org',
        body: { assessmentId: 'asmA', outcome: 'remediate', decisionNotes: 'Fix MFA gaps' },
      }),
      rem as any,
      rejectedCase.d
    );
    expect(rem.statusCode).toBe(200);
    expect(rejectedCase.store.decisionOutcome).toBe('remediate');
    expect(rejectedCase.store.decisionNotes).toBe('Fix MFA gaps');
    expect(rejectedCase.store.portalOpen).toBe(true);

    const rejected = mockRes();
    await handleOrgDecision(
      req({ token: 'org', body: { assessmentId: 'asmA', outcome: 'rejected' } }),
      rejected as any,
      rejectedCase.d
    );
    expect(rejected.statusCode).toBe(200);
    expect(rejectedCase.store.decisionOutcome).toBe('rejected');
    expect(rejectedCase.store.portalOpen).toBe(false);
    expect(rejectedCase.store.decisionNotes).toBeUndefined();
    expect(rejectedCase.store.decisionNotes).not.toBe('Fix MFA gaps');
    expect(rejectedCase.store.remediationOwner).toBeUndefined();
    expect(rejectedCase.store.remediationDueAt).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(rejectedCase.store, 'decisionNotes')).toBe(
      false
    );

    const approvedCase = transactionalStore();
    await handleOrgDecision(
      req({
        token: 'org',
        body: { assessmentId: 'asmA', outcome: 'remediate', decisionNotes: 'Fix MFA gaps' },
      }),
      mockRes() as any,
      approvedCase.d
    );
    const approved = mockRes();
    await handleOrgDecision(
      req({ token: 'org', body: { assessmentId: 'asmA', outcome: 'approved' } }),
      approved as any,
      approvedCase.d
    );
    expect(approved.statusCode).toBe(200);
    expect(approvedCase.store.decisionOutcome).toBe('approved');
    expect(approvedCase.store.decisionNotes).toBeUndefined();
    expect(approvedCase.store.decisionNotes).not.toBe('Fix MFA gaps');
    expect(approvedCase.store.remediationOwner).toBeUndefined();
    expect(approvedCase.store.remediationDueAt).toBeUndefined();
  });

  it('allows approved after remediate', async () => {
    const { store, d } = transactionalStore({
      decisionOutcome: 'remediate',
      decisionNotes: 'fix SSO',
      decidedAt: '2026-08-15T12:00:00.000Z',
      portalOpen: false,
      status: 'Under Review',
      submittedSnapshot: { answers: { q1: 'No' } },
    });
    const res = mockRes();
    await handleOrgDecision(
      req({ token: 'org', body: { assessmentId: 'asmA', outcome: 'approved' } }),
      res as any,
      d
    );
    expect(res.statusCode).toBe(200);
    expect(store.decisionOutcome).toBe('approved');
    expect(store.decisionNotes).toBeUndefined();
    expect(store.submittedSnapshot).toEqual({ answers: { q1: 'No' } });
  });

  it('allows conditional after remediate', async () => {
    const { store, d } = transactionalStore({
      decisionOutcome: 'remediate',
      decidedAt: '2026-08-15T12:00:00.000Z',
      submittedSnapshot: { answers: { q1: 'No' } },
    });
    const res = mockRes();
    await handleOrgDecision(
      req({
        token: 'org',
        body: { assessmentId: 'asmA', outcome: 'conditional', decisionNotes: 'conditions' },
      }),
      res as any,
      d
    );
    expect(res.statusCode).toBe(200);
    expect(store.decisionOutcome).toBe('conditional');
  });

  it('allows rejected after remediate', async () => {
    const { store, d } = transactionalStore({
      decisionOutcome: 'remediate',
      decidedAt: '2026-08-15T12:00:00.000Z',
      submittedSnapshot: { answers: { q1: 'No' } },
    });
    const res = mockRes();
    await handleOrgDecision(
      req({
        token: 'org',
        body: { assessmentId: 'asmA', outcome: 'rejected', decisionNotes: 'nope' },
      }),
      res as any,
      d
    );
    expect(res.statusCode).toBe(200);
    expect(store.decisionOutcome).toBe('rejected');
  });

  it('rejects a terminal decision followed by any later decision', async () => {
    const { store, d } = transactionalStore();
    const first = mockRes();
    await handleOrgDecision(
      req({ token: 'org', body: { assessmentId: 'asmA', outcome: 'approved' } }),
      first as any,
      d
    );
    expect(first.statusCode).toBe(200);
    expect(store.decisionOutcome).toBe('approved');

    const second = mockRes();
    await handleOrgDecision(
      req({
        token: 'org',
        body: { assessmentId: 'asmA', outcome: 'remediate', decisionNotes: 'too late' },
      }),
      second as any,
      d
    );
    expect(second.statusCode).toBe(409);
  });

  it('concurrent terminal decisions keep only one final result', async () => {
    const start: Record<string, unknown> = {
      organizationId: 'org1',
      questions: [APPROVABLE_QUESTION],
      answers: {},
      status: 'Under Review',
    };
    let committed: Record<string, unknown> | null = null;
    const d = deps({
      runAssessmentTransaction: vi.fn(async (_id, updater) => {
        const patch = await updater({ ...start });
        if (
          committed &&
          (committed.decisionOutcome === 'approved' ||
            committed.decisionOutcome === 'conditional' ||
            committed.decisionOutcome === 'rejected')
        ) {
          throw new HttpError(409, 'A terminal decision already exists');
        }
        committed = { ...start, ...patch };
        return patch;
      }),
    });
    const a = mockRes();
    const b = mockRes();
    await handleOrgDecision(
      req({ token: 'org', body: { assessmentId: 'asmA', outcome: 'approved' } }),
      a as any,
      d
    );
    await handleOrgDecision(
      req({ token: 'org', body: { assessmentId: 'asmA', outcome: 'rejected' } }),
      b as any,
      d
    );
    expect(a.statusCode).toBe(200);
    expect(b.statusCode).toBe(409);
    expect((committed as Record<string, unknown> | null)?.decisionOutcome).toBe('approved');
  });

  function assertNoUndefinedValues(patch: Record<string, unknown>) {
    for (const [key, value] of Object.entries(patch)) {
      expect(value, key).not.toBeUndefined();
    }
  }

  it('clears decisionNotes with a Firestore delete and no undefined values for rejected without notes', async () => {
    let patch: Record<string, unknown> | undefined;
    const d = deps({
      runAssessmentTransaction: vi.fn(async (_id, updater) => {
        patch = await updater({
          organizationId: 'org1',
          questions: [],
          answers: {},
          status: 'Under Review',
        });
        return patch!;
      }),
    });
    const res = mockRes();
    await handleOrgDecision(
      req({ token: 'org', body: { assessmentId: 'asmA', outcome: 'rejected' } }),
      res as any,
      d
    );
    expect(res.statusCode).toBe(200);
    expect(patch).toBeDefined();
    expect(patch!.decisionNotes).toBeNull();
    assertNoUndefinedValues(patch!);
    expect(patch!.decisionOutcome).toBe('rejected');
    expect(patch!.decidedAt).toBeTruthy();
    expect(patch!.decidedBy).toBe('user-1');
    expect(patch!.decidedByName).toBe('a@org.example');
  });

  it('maps null decisionNotes to a Firestore delete without leaking undefined or a sentinel in the API patch', () => {
    const current = {
      decisionOutcome: 'remediate',
      decisionNotes: 'Fix MFA gaps',
      portalOpen: true,
    };
    expect({ ...current, decisionOutcome: 'rejected' }.decisionNotes).toBe('Fix MFA gaps');

    const patch = {
      decisionOutcome: 'rejected',
      decisionNotes: null,
      remediationOwner: null,
      remediationDueAt: null,
    };
    assertNoUndefinedValues(patch);
    expect(JSON.parse(JSON.stringify(patch)).decisionNotes).toBeNull();

    const firestoreUpdate = toFirestoreAssessmentUpdate(patch);
    expect(isFirestoreDeleteSentinel(firestoreUpdate.decisionNotes)).toBe(true);
    expect(isFirestoreDeleteSentinel(firestoreUpdate.remediationOwner)).toBe(true);
    expect(isFirestoreDeleteSentinel(firestoreUpdate.remediationDueAt)).toBe(true);

    const applied = applyFirestoreAssessmentUpdate(current, patch);
    expect(Object.prototype.hasOwnProperty.call(applied, 'decisionNotes')).toBe(false);
    expect(applied.decisionNotes).not.toBe('Fix MFA gaps');
    expect(applied.decisionOutcome).toBe('rejected');
  });

  it('clears decisionNotes with a Firestore delete and no undefined values for approved without notes', async () => {
    let patch: Record<string, unknown> | undefined;
    const d = deps({
      runAssessmentTransaction: vi.fn(async (_id, updater) => {
        patch = await updater({
          organizationId: 'org1',
          questions: [APPROVABLE_QUESTION],
          answers: {},
          status: 'Under Review',
        });
        return patch!;
      }),
    });
    const res = mockRes();
    await handleOrgDecision(
      req({ token: 'org', body: { assessmentId: 'asmA', outcome: 'approved' } }),
      res as any,
      d
    );
    expect(res.statusCode).toBe(200);
    expect(patch!.decisionNotes).toBeNull();
    assertNoUndefinedValues(patch!);
  });
});

describe('org decision readiness parity (#124)', () => {
  function readinessDeps(current: Record<string, unknown>) {
    let capturedPatch: Record<string, unknown> | null = null;
    const d = deps({
      runAssessmentTransaction: vi.fn(async (_id, updater) => {
        const patch = await updater({
          organizationId: 'org1',
          questions: [APPROVABLE_QUESTION],
          answers: {},
          ...current,
        });
        capturedPatch = patch;
        return patch;
      }),
    });
    return { d, getPatch: () => capturedPatch };
  }

  async function decide(
    current: Record<string, unknown>,
    outcome: string,
    extra: Record<string, unknown> = {},
  ) {
    const { d, getPatch } = readinessDeps(current);
    const res = mockRes();
    await handleOrgDecision(
      req({ token: 'org', body: { assessmentId: 'asmA', outcome, ...extra } }),
      res as any,
      d,
    );
    return { res, getPatch };
  }

  it('rejects a Not Started zero-progress assessment before any write', async () => {
    const { res, getPatch } = await decide({ status: 'Not Started', progressPct: 0, progress: 0 }, 'approved');
    expect(res.statusCode).toBe(409);
    expect((res.body as { error?: string }).error).toMatch(/not been started/);
    expect(getPatch()).toBeNull();
  });

  it('rejects a zero-progress assessment with no status', async () => {
    const { res, getPatch } = await decide({ progress: 0 }, 'rejected');
    expect(res.statusCode).toBe(409);
    expect(getPatch()).toBeNull();
  });

  it('rejects In Progress when progress is still zero', async () => {
    const { res, getPatch } = await decide({ status: 'In Progress', progressPct: 0, progress: 0 }, 'approved');
    expect(res.statusCode).toBe(409);
    expect(getPatch()).toBeNull();
  });

  it('allows a started in-progress assessment to be decided', async () => {
    const { res, getPatch } = await decide({ status: 'In Progress', progressPct: 40, progress: 40 }, 'approved');
    expect(res.statusCode).toBe(200);
    expect(getPatch()?.decisionOutcome).toBe('approved');
  });

  it('allows an Under Review assessment even at zero progress', async () => {
    const { res, getPatch } = await decide({ status: 'Under Review', progressPct: 0, progress: 0 }, 'approved');
    expect(res.statusCode).toBe(200);
    expect(getPatch()?.decisionOutcome).toBe('approved');
  });

  it('allows a Completed assessment to be decided', async () => {
    const { res, getPatch } = await decide(
      { status: 'Completed', progressPct: 100, progress: 100 },
      'rejected',
    );
    expect(res.statusCode).toBe(200);
    expect(getPatch()?.decisionOutcome).toBe('rejected');
  });

  it('keeps the terminal-decision rejection ahead of the readiness check', async () => {
    const { res, getPatch } = await decide(
      { status: 'Not Started', progressPct: 0, decisionOutcome: 'approved' },
      'rejected',
    );
    expect(res.statusCode).toBe(409);
    expect((res.body as { error?: string }).error).toMatch(/terminal decision already exists/);
    expect(getPatch()).toBeNull();
  });
});

describe('empty assessment archive', () => {
  it('allows an authorized admin archive via the server path', async () => {
    const res = mockRes();
    await handleArchiveEmptyAssessment(
      req({ token: 'org', body: { assessmentId: 'asmA', reason: 'Legacy empty snapshot' } }),
      res as any,
      deps()
    );
    expect(res.statusCode).toBe(200);
  });

  it('rejects a non-admin member archive', async () => {
    const res = mockRes();
    await handleArchiveEmptyAssessment(
      req({ token: 'member', body: { assessmentId: 'asmA', reason: 'Legacy empty snapshot' } }),
      res as any,
      deps()
    );
    expect(res.statusCode).toBe(403);
  });
});

describe('#436 B4: the decision entry records the flagged answers as the server sees them', () => {
  async function decideOver(answers: Record<string, string>, extra: Record<string, unknown> = {}) {
    let intent: any = null;
    const current = {
      organizationId: 'org1',
      vendorId: 'vendor-1',
      status: 'Under Review',
      progressPct: 100,
      progress: 100,
      questions: [
        { id: 'q1', category: 'Access', question: 'SECRET QUESTION TEXT one', required: true },
        { id: 'q2', category: 'Access', question: 'SECRET QUESTION TEXT two', required: true },
        { id: 'q3', category: 'Access', question: 'SECRET QUESTION TEXT three', required: true },
      ],
      answers,
      ...extra,
    };
    const d = deps({
      runAssessmentTransaction: vi.fn(async (_id, updater, auditIntentFactory) => {
        const patch = await updater(current);
        intent = auditIntentFactory?.(current, patch) ?? null;
        return patch;
      }),
    });
    const res = mockRes();
    await handleOrgDecision(
      // The browser sends its own idea of the exceptions; it is ignored.
      req({ token: 'org', body: { assessmentId: 'asmA', outcome: 'rejected', exceptions: [], flaggedAnswerCount: 0 } }),
      res as any,
      d,
    );
    expect(res.statusCode).toBe(200);
    return intent;
  }

  it('counts each flagged question once and keeps "no file" apart, without question or answer text', async () => {
    const intent = await decideOver({ q1: 'No', q2: 'Partially', q3: 'Yes' });
    expect(intent.eventType).toBe('decision.finalized');
    expect(intent.payload.flaggedQuestionCount).toBe(2);
    expect(intent.payload.noFileQuestionCount).toBe(3);
    expect(intent.payload.flagCounts).toEqual({ negative: 2, no_file: 3 });
    const text = JSON.stringify(intent);
    expect(text).not.toContain('SECRET QUESTION TEXT');
    expect(text).not.toContain('Partially');
    expect(text).not.toContain('"q1"');
  });

  it('records no flagged question when every answer is Yes and no file was asked for', async () => {
    const intent = await decideOver({ q1: 'Yes', q2: 'Yes', q3: 'Yes' });
    expect(intent.payload.flaggedQuestionCount).toBe(0);
    expect(intent.payload.noFileQuestionCount).toBe(3);
    expect(intent.payload.flagCounts).toEqual({ no_file: 3 });
  });

  it('counts an unanswered required question', async () => {
    const intent = await decideOver({ q1: 'Yes', q2: 'Yes' });
    expect(intent.payload.flaggedQuestionCount).toBe(1);
    expect(intent.payload.noFileQuestionCount).toBe(2);
    expect(intent.payload.flagCounts).toEqual({ unanswered: 1, no_file: 2 });
  });

  it('records a blocked file even when a clean file sits next to it', async () => {
    const intent = await decideOver(
      { q1: 'Yes', q2: 'Yes', q3: 'Yes' },
      {
        evidenceByQuestion: {
          q1: [
            { fileName: 'SECRET-FILE-NAME.pdf', storagePath: 'p/1' },
            { fileName: 'SECRET-FILE-NAME-2.pdf', storagePath: 'p/1bad' },
          ],
          q2: [{ fileName: 'b.pdf', storagePath: 'p/2' }],
          q3: [{ fileName: 'c.pdf', storagePath: 'p/3' }],
        },
        evidenceTrustByStoragePath: {
          'p/1': { state: 'clean', storagePath: 'p/1', updatedAt: 't' },
          'p/1bad': { state: 'quarantined', storagePath: 'p/1bad', updatedAt: 't' },
          'p/2': { state: 'clean', storagePath: 'p/2', updatedAt: 't' },
          'p/3': { state: 'clean', storagePath: 'p/3', updatedAt: 't' },
        },
      },
    );
    expect(intent.payload.flaggedQuestionCount).toBe(1);
    expect(intent.payload.noFileQuestionCount).toBe(0);
    expect(intent.payload.flagCounts).toEqual({ untrusted_file: 1 });
    expect(JSON.stringify(intent)).not.toContain('SECRET-FILE-NAME');
  });

  it('keeps the same entry id whatever is flagged, so a retry adds nothing', async () => {
    const a = await decideOver({ q1: 'No', q2: 'Yes', q3: 'Yes' });
    const b = await decideOver({ q1: 'No', q2: 'No', q3: 'Yes' });
    expect(a.eventId).toBe(b.eventId);
  });
});

describe('#436 B4: archiving an empty assessment is recorded with the change', () => {
  function archiveWith(current: Record<string, unknown>) {
    let intent: any = null;
    const d = deps({
      runAssessmentTransaction: vi.fn(async (_id, updater, auditIntentFactory) => {
        const patch = await updater(current);
        intent = auditIntentFactory?.(current, patch) ?? null;
        return patch;
      }),
    });
    return { d, getIntent: () => intent };
  }
  const emptyAssessment = { organizationId: 'org1', vendorId: 'vendor-1', status: 'Sent', questions: [] };

  it('hands the transaction one assessment.archived entry with who, why and the earlier status', async () => {
    const { d, getIntent } = archiveWith(emptyAssessment);
    const res = mockRes();
    await handleArchiveEmptyAssessment(
      req({ token: 'org', body: { assessmentId: 'asmA', reason: 'Legacy empty snapshot' } }),
      res as any,
      d,
    );
    expect(res.statusCode).toBe(200);
    const intent = getIntent();
    expect(intent.eventId).toMatch(/^mat_[0-9a-f]{64}$/);
    expect(intent).toMatchObject({
      tenantId: 'org1',
      eventType: 'assessment.archived',
      actorType: 'user',
      objectType: 'assessment',
      objectId: 'asmA',
      payload: {
        vendorId: 'vendor-1',
        previousStatus: 'Sent',
        hasReason: true,
        emptyQuestionSnapshot: true,
      },
    });
    expect(JSON.stringify(intent)).not.toContain('Legacy empty snapshot');
    expect(typeof intent.actorId).toBe('string');
    expect(intent.createdAt).toBe((res.body as any).patch.archivedAt);
  });

  it('uses the same entry id for a retry of the same archive', async () => {
    const ids: string[] = [];
    for (const reason of ['first try', 'second try']) {
      const { d, getIntent } = archiveWith(emptyAssessment);
      await handleArchiveEmptyAssessment(
        req({ token: 'org', body: { assessmentId: 'asmA', reason } }),
        mockRes() as any,
        d,
      );
      ids.push(getIntent().eventId);
    }
    expect(ids[0]).toBe(ids[1]);
  });

  it('refuses to archive, and records nothing, when the assessment has no organization', async () => {
    const { d, getIntent } = archiveWith({ ...emptyAssessment, organizationId: '' });
    const res = mockRes();
    await handleArchiveEmptyAssessment(
      req({ token: 'org', body: { assessmentId: 'asmA', reason: 'x' } }),
      res as any,
      d,
    );
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(getIntent()).toBeNull();
  });

  it('records nothing for an assessment that already has questions', async () => {
    const { d, getIntent } = archiveWith({ ...emptyAssessment, questions: [{ id: 'q1' }] });
    const res = mockRes();
    await handleArchiveEmptyAssessment(
      req({ token: 'org', body: { assessmentId: 'asmA', reason: 'x' } }),
      res as any,
      d,
    );
    expect(res.statusCode).toBe(409);
    expect(getIntent()).toBeNull();
  });
});

describe('decision vendor projection (#124 findings 7–8)', () => {
  function vendorTx(vendor: Record<string, unknown> | null) {
    const writes: Array<{ path: string; data: Record<string, unknown>; opts: unknown }> = [];
    const db = {
      collection: (name: string) => ({
        doc: (id: string) => ({ path: `${name}/${id}` }),
      }),
    };
    const tx = {
      get: vi.fn(async () => ({ exists: vendor !== null, data: () => vendor || undefined })),
      set: vi.fn((ref: { path: string }, data: Record<string, unknown>, opts: unknown) => {
        writes.push({ path: ref.path, data, opts });
      }),
    };
    const d = deps({
      runAssessmentTransaction: vi.fn(async (_id, updater, _audit, _skip, related) => {
        const current = {
          organizationId: 'org1',
          vendorId: 'vendor-1',
          questions: [APPROVABLE_QUESTION],
          answers: {},
          status: 'Under Review',
          submittedSnapshot: { submittedAt: '2026-10-30T12:00:00.000Z' },
        };
        const patch = await updater(current);
        const commit = await related?.(tx as any, db as any, current, patch);
        commit?.();
        return patch;
      }),
    });
    return { d, writes };
  }

  it('writes residual risk level, nextReviewAt and updatedAt (no invented riskScore) on remediate', async () => {
    const { d, writes } = vendorTx({ organizationId: 'org1', riskScore: 0 });
    const res = mockRes();
    await handleOrgDecision(
      req({
        token: 'org',
        body: {
          assessmentId: 'asmA',
          outcome: 'remediate',
          decisionNotes: 'fix SSO',
          residualRiskLevel: 'High',
          remediationDueAt: '2026-11-30',
        },
      }),
      res as any,
      d,
    );
    expect(res.statusCode).toBe(200);
    expect(writes).toHaveLength(1);
    expect(writes[0].path).toBe('vendors/vendor-1');
    expect(writes[0].opts).toEqual({ merge: true });
    expect(writes[0].data).toMatchObject({ residualRiskLevel: 'High' });
    expect(writes[0].data).not.toHaveProperty('riskScore');
    expect(String(writes[0].data.nextReviewAt)).toContain('2026-11-30');
    expect(writes[0].data.updatedAt).toBeTruthy();
    expect(writes[0].data.assessmentStatus).toBeUndefined();
  });

  it('marks the vendor Completed with a 12-month review on approve', async () => {
    const { d, writes } = vendorTx({ organizationId: 'org1' });
    const res = mockRes();
    await handleOrgDecision(
      req({ token: 'org', body: { assessmentId: 'asmA', outcome: 'approved', residualRiskLevel: 'Low' } }),
      res as any,
      d,
    );
    expect(res.statusCode).toBe(200);
    expect(writes[0].data).toMatchObject({ residualRiskLevel: 'Low', assessmentStatus: 'Completed' });
    expect(writes[0].data).not.toHaveProperty('riskScore');
    const updated = Date.parse(String(writes[0].data.updatedAt));
    const next = Date.parse(String(writes[0].data.nextReviewAt));
    expect(next - updated).toBeGreaterThan(360 * 24 * 3600 * 1000);
  });

  it('never projects onto a vendor from another tenant or a missing vendor', async () => {
    for (const vendor of [{ organizationId: 'org2' }, null]) {
      const { d, writes } = vendorTx(vendor);
      const res = mockRes();
      await handleOrgDecision(
        req({ token: 'org', body: { assessmentId: 'asmA', outcome: 'approved' } }),
        res as any,
        d,
      );
      expect(res.statusCode).toBe(200);
      expect(writes).toHaveLength(0);
    }
  });
});
