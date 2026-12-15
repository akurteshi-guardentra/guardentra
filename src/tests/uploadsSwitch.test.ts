import { describe, expect, it, vi } from 'vitest';
import {
  handlePortalSubmit,
  handlePortalValidate,
  type EvidenceDeps,
} from '../../server/lib/evidenceAccess';
import {
  readUploadsEnabled,
  uploadsSwitchOn,
  UPLOADS_DISABLED_CODE,
} from '../../server/lib/uploadsSwitch';
import { recoveryWrite, uploadsSwitchOn as clientUploadsSwitchOn } from '../lib/uploadsSwitch';

/**
 * No-upload launch (Dec 13 launch checklist): uploads are off unless Firestore
 * system/uploads has enabled === true. These pin the server half of the switch.
 * storage.rules / firestore.rules are covered by the emulator suites.
 */

function mockRes() {
  const res = {
    statusCode: 200,
    body: null as unknown,
    status(n: number) {
      this.statusCode = n;
      return this;
    },
    json(b: unknown) {
      this.body = b;
      return this;
    },
  };
  return res;
}

function req(body: Record<string, unknown>) {
  return { headers: { authorization: 'Bearer portal-a' }, body, query: {} } as any;
}

const storedEvidence = {
  q1: [{ fileName: 'old.pdf', storagePath: 'portal/asmA/old.pdf', questionId: 'q1' }],
};
const clientEvidence = {
  q1: [{ fileName: 'new.pdf', storagePath: 'portal/asmA/new.pdf', questionId: 'q1' }],
};

function deps(uploadsOn: boolean, current: Record<string, unknown> = {}) {
  const patches: Record<string, unknown>[] = [];
  const d: EvidenceDeps = {
    verifyIdToken: vi.fn(async () => ({ uid: 'portal_asmA', portalAssessmentId: 'asmA' }) as any),
    getAssessment: vi.fn(async () => ({ organizationId: 'org1', portalOpen: true, status: 'In Progress' })),
    getUser: vi.fn(async () => null),
    getStorageMetadata: vi.fn(async () => ({ contentType: 'application/pdf', size: 1200, generation: '1' })),
    clearDownloadToken: vi.fn(async () => undefined),
    writeTrustRecord: vi.fn(async (_id, storagePath, record) => ({ ...record, storagePath })),
    signReadUrl: vi.fn(async () => 'https://signed.example/tmp'),
    uploadsEnabled: vi.fn(async () => uploadsOn),
    runAssessmentTransaction: vi.fn(async (_id, updater, _audit, _skip, related) => {
      const doc = {
        organizationId: 'org1',
        vendorId: 'vendor-1',
        portalOpen: true,
        status: 'In Progress',
        sentAt: '2026-10-07T10:00:00.000Z',
        questions: [{ id: 'q1', question: 'MFA?', type: 'yesno', options: ['Yes', 'No'], required: true }],
        ...current,
      };
      const patch = await updater(doc);
      const tx = {
        get: vi.fn(async () => ({ exists: true, data: () => ({ organizationId: 'org1' }) })),
        set: vi.fn(),
      } as any;
      const db = { collection: vi.fn(() => ({ doc: vi.fn(() => ({ id: 'vendor-1' })) })) } as any;
      (await related?.(tx, db, doc, patch))?.();
      patches.push(patch);
      return patch;
    }),
  };
  return { d, patches };
}

const submitBody = {
  assessmentId: 'asmA',
  answers: { q1: 'Yes' },
  comments: {},
  evidenceByQuestion: clientEvidence,
  attestations: { accuracy: true, authority: true, attestedByName: 'Vendor User' },
  answerProposals: {},
};

describe('no-upload launch: evidence-validate', () => {
  it('refuses with UPLOADS_DISABLED and touches no Storage object or trust record', async () => {
    const { d } = deps(false);
    const res = mockRes();
    await handlePortalValidate(req({ assessmentId: 'asmA', storagePath: 'portal/asmA/a.pdf' }), res as any, d);
    expect(res.statusCode).toBe(403);
    expect((res.body as { code?: string }).code).toBe(UPLOADS_DISABLED_CODE);
    expect(d.getStorageMetadata).not.toHaveBeenCalled();
    expect(d.clearDownloadToken).not.toHaveBeenCalled();
    expect(d.writeTrustRecord).not.toHaveBeenCalled();
  });

  it('still authenticates first: a missing token is 401, not an uploads message', async () => {
    const { d } = deps(false);
    const res = mockRes();
    await handlePortalValidate(
      { headers: {}, body: { assessmentId: 'asmA', storagePath: 'portal/asmA/a.pdf' }, query: {} } as any,
      res as any,
      d,
    );
    expect(res.statusCode).toBe(401);
    expect(d.uploadsEnabled).not.toHaveBeenCalled();
  });

  it('with uploads on, validation proceeds as before (control)', async () => {
    const { d } = deps(true);
    const res = mockRes();
    await handlePortalValidate(req({ assessmentId: 'asmA', storagePath: 'portal/asmA/a.pdf' }), res as any, d);
    expect(res.statusCode).not.toBe(403);
    expect(d.writeTrustRecord).toHaveBeenCalled();
  });
});

describe('no-upload launch: portal submit', () => {
  it('ignores client evidence references and keeps the stored ones', async () => {
    const { d, patches } = deps(false, { evidenceByQuestion: storedEvidence });
    const res = mockRes();
    await handlePortalSubmit(req(submitBody), res as any, d);
    expect(res.statusCode).toBe(200);
    expect(patches[0].evidenceByQuestion).toEqual(storedEvidence);
    expect((patches[0].submittedSnapshot as Record<string, unknown>).evidenceByQuestion).toEqual(storedEvidence);
  });

  it('submits with an empty evidence map when nothing was stored (no dead end)', async () => {
    const { d, patches } = deps(false);
    const res = mockRes();
    await handlePortalSubmit(req(submitBody), res as any, d);
    expect(res.statusCode).toBe(200);
    expect(patches[0].evidenceByQuestion).toEqual({});
  });

  it('with uploads on, the client evidence list is used as before (control)', async () => {
    const { d, patches } = deps(true, { evidenceByQuestion: storedEvidence });
    const res = mockRes();
    await handlePortalSubmit(req(submitBody), res as any, d);
    expect(res.statusCode).toBe(200);
    expect(patches[0].evidenceByQuestion).toEqual(clientEvidence);
  });
});

describe('uploads switch reader (fail closed)', () => {
  const db = (get: () => Promise<unknown>) =>
    ({ collection: vi.fn(() => ({ doc: vi.fn(() => ({ get })) })) }) as any;

  it('is on only for enabled === true', async () => {
    await expect(readUploadsEnabled(db(async () => ({ exists: true, data: () => ({ enabled: true }) })))).resolves.toBe(true);
  });

  it('is off when the document is missing', async () => {
    await expect(readUploadsEnabled(db(async () => ({ exists: false, data: () => undefined })))).resolves.toBe(false);
  });

  it('is off for the string "true", false, or no field', async () => {
    for (const data of [{ enabled: 'true' }, { enabled: false }, {}]) {
      await expect(readUploadsEnabled(db(async () => ({ exists: true, data: () => data })))).resolves.toBe(false);
    }
  });

  it('is off when the read fails', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(readUploadsEnabled(db(async () => { throw new Error('unavailable'); }))).resolves.toBe(false);
    err.mockRestore();
  });

  it('server and client agree on what counts as on', () => {
    for (const data of [{ enabled: true }, { enabled: 'true' }, { enabled: 1 }, {}, null, undefined]) {
      expect(clientUploadsSwitchOn(data as any)).toBe(uploadsSwitchOn(data as any));
    }
  });
});

describe('recoveryWrite (#304: stored evidence is never cleared while uploads are off)', () => {
  const patch = { progress: 0, evidenceByQuestion: {} };
  const stored = { q1: [{ storagePath: 'portal/a/bad.pdf' }] };
  it('uploads off with stored evidence: leaves the evidence map out', () => {
    expect(recoveryWrite(patch, stored, false)).toEqual({ progress: 0 });
  });
  it('uploads off with nothing stored, or uploads on: keeps the patch as it was', () => {
    expect(recoveryWrite(patch, undefined, false)).toEqual(patch);
    expect(recoveryWrite(patch, {}, false)).toEqual(patch);
    expect(recoveryWrite(patch, stored, true)).toEqual(patch);
  });
});
