import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The reviewer's file download names the client workspace when one is open, and nothing otherwise. */
const ws = vi.hoisted(() => ({ headers: {} as Record<string, string>, askedFor: [] as unknown[] }));
vi.mock('../lib/partner/activeWorkspace', () => ({
  workspaceHeaders: (uid: unknown) => {
    ws.askedFor.push(uid);
    return ws.headers;
  },
}));
vi.mock('../firebase', () => ({ auth: { currentUser: { uid: 'u-1' } }, db: {}, storage: {} }));
vi.mock('../lib/authHeaders', () => ({
  authHeaders: async (extra: Record<string, string> = {}) => ({ Authorization: 'Bearer test', ...extra }),
}));

import { fetchOrgEvidenceDownloadUrl } from '../lib/vendor/evidenceUpload';

let sent: Record<string, string>[] = [];
beforeEach(() => {
  sent = [];
  ws.headers = {};
  ws.askedFor = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit = {}) => {
      sent.push((init.headers || {}) as Record<string, string>);
      return new Response(JSON.stringify({ url: 'https://files.example/signed' }), { status: 200 });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('reviewer evidence download', () => {
  it('at home sends only the sign-in token', async () => {
    await expect(fetchOrgEvidenceDownloadUrl({ assessmentId: 'a1', storagePath: 'p/f.pdf' })).resolves.toBe(
      'https://files.example/signed',
    );
    expect(sent).toEqual([{ Authorization: 'Bearer test' }]);
  });

  it('in a client workspace names that workspace, for the signed-in person', async () => {
    ws.headers = { 'X-Guardentra-Workspace': 'org-client' };
    await fetchOrgEvidenceDownloadUrl({ assessmentId: 'a1', storagePath: 'p/f.pdf' });
    expect(sent).toEqual([{ Authorization: 'Bearer test', 'X-Guardentra-Workspace': 'org-client' }]);
    expect(ws.askedFor).toEqual(['u-1']);
  });
});
