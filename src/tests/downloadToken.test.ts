// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { Storage } from '@google-cloud/storage';
import {
  DOWNLOAD_TOKEN_METADATA_KEY,
  DOWNLOAD_TOKEN_REMOVAL_FAILED,
  clearDownloadTokenAtGeneration,
  type DownloadTokenFile,
} from '../../server/lib/downloadToken';

const UNSAFE_GENERATION = '9007199254740993';

type HttpCall = {
  method?: string;
  uri?: string;
  json?: { metadata?: Record<string, unknown> };
  qs?: Record<string, unknown>;
};

function logicFile(readback: () => unknown, failUpdate = false) {
  const setMetadata = vi.fn(async () => {
    if (failUpdate) throw Object.assign(new Error('precondition'), { code: 412 });
    return [{ generation: UNSAFE_GENERATION, metadata: { note: 'keep' } }];
  });
  const getMetadata = vi.fn(async () => readback());
  const file: DownloadTokenFile = { setMetadata, getMetadata };
  return { file, setMetadata, getMetadata };
}

function sdkHarness(responses: Array<unknown | Error>) {
  const storage = new Storage({ projectId: 'synthetic-project' });
  const file = storage.bucket('synthetic-bucket').file('portal/asm/a.pdf');
  const calls: HttpCall[] = [];
  const request = (reqOpts: HttpCall, callback: (err: Error | null, body?: unknown) => void) => {
    calls.push({
      method: reqOpts.method,
      uri: reqOpts.uri,
      json: reqOpts.json,
      qs: reqOpts.qs ? { ...reqOpts.qs } : undefined,
    });
    const next = responses[calls.length - 1];
    if (next instanceof Error) callback(next);
    else callback(null, next);
  };
  (storage as unknown as { request: typeof request }).request = request;
  return { file, calls };
}

function clearedBody(generation: string) {
  return { generation, metadata: { note: 'keep' } };
}

describe('download token removal', () => {
  it('accepts one pinned update when readback generation matches and the token key is absent', async () => {
    const { file, setMetadata, getMetadata } = logicFile(() => [
      { generation: UNSAFE_GENERATION, metadata: { note: 'keep' } },
    ]);
    await clearDownloadTokenAtGeneration(file, UNSAFE_GENERATION);
    expect(setMetadata).toHaveBeenCalledOnce();
    expect(setMetadata).toHaveBeenCalledWith(
      { metadata: { [DOWNLOAD_TOKEN_METADATA_KEY]: null } },
      { ifGenerationMatch: UNSAFE_GENERATION },
    );
    expect(getMetadata).toHaveBeenCalledOnce();
  });

  it('does not call metadata update when the generation cannot be pinned', async () => {
    const { file, setMetadata, getMetadata } = logicFile(() => [{ generation: '1', metadata: {} }]);
    await expect(clearDownloadTokenAtGeneration(file, '')).rejects.toThrow(
      'Storage object generation is unavailable.',
    );
    await expect(clearDownloadTokenAtGeneration(file, 1.5)).rejects.toThrow(
      'Storage object generation is unavailable.',
    );
    expect(setMetadata).not.toHaveBeenCalled();
    expect(getMetadata).not.toHaveBeenCalled();
  });

  it('fails closed on an update error and does not read back or retry', async () => {
    const { file, setMetadata, getMetadata } = logicFile(() => [{ generation: '1001', metadata: {} }], true);
    await expect(clearDownloadTokenAtGeneration(file, '1001')).rejects.toThrow(DOWNLOAD_TOKEN_REMOVAL_FAILED);
    expect(setMetadata).toHaveBeenCalledOnce();
    expect(getMetadata).not.toHaveBeenCalled();
  });

  it('sends one installed-SDK patch that nulls only the token key, then reads that generation back', async () => {
    const { file, calls } = sdkHarness([
      clearedBody(UNSAFE_GENERATION),
      clearedBody(UNSAFE_GENERATION),
    ]);
    await clearDownloadTokenAtGeneration(file, UNSAFE_GENERATION);
    expect(calls).toHaveLength(2);
    expect(calls[0]?.method).toBe('PATCH');
    expect(calls[0]?.json).toEqual({ metadata: { [DOWNLOAD_TOKEN_METADATA_KEY]: null } });
    expect(calls[0]?.qs?.ifGenerationMatch).toBe(UNSAFE_GENERATION);
    expect(typeof calls[0]?.qs?.ifGenerationMatch).toBe('string');
    expect(calls[1]?.method ?? 'GET').toBe('GET');
    expect(decodeURIComponent(calls[1]?.uri ?? '')).toContain('portal/asm/a.pdf');
    expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(1);
  });

  it.each([
    {
      name: 'retained token',
      readback: { generation: '1001', metadata: { note: 'keep', [DOWNLOAD_TOKEN_METADATA_KEY]: 'synthetic-retained' } },
    },
    {
      name: 'wrong generation',
      readback: { generation: '1002', metadata: { note: 'keep' } },
    },
  ])('refuses a $name readback and does not patch another generation', async ({ readback }) => {
    const { file, calls } = sdkHarness([clearedBody('1001'), readback]);
    await expect(clearDownloadTokenAtGeneration(file, '1001')).rejects.toThrow(DOWNLOAD_TOKEN_REMOVAL_FAILED);
    expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(1);
    expect(calls[0]?.qs?.ifGenerationMatch).toBe('1001');
  });

  it('fails closed when the readback request errors and does not patch again', async () => {
    const { file, calls } = sdkHarness([clearedBody('1001'), new Error('readback failed')]);
    await expect(clearDownloadTokenAtGeneration(file, '1001')).rejects.toThrow(DOWNLOAD_TOKEN_REMOVAL_FAILED);
    expect(calls.filter((call) => call.method === 'PATCH')).toHaveLength(1);
  });
});
