// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  DOWNLOAD_TOKEN_METADATA_KEY,
  clearDownloadTokenAtGeneration,
  type DownloadTokenFile,
} from '../../server/lib/downloadToken';

const UNSAFE_GENERATION = '9007199254740993';

function fileSpy() {
  const setMetadata = vi.fn(async () => undefined);
  const file: DownloadTokenFile = { setMetadata };
  return { file, setMetadata };
}

describe('download token removal', () => {
  it('pins the exact observed generation string', async () => {
    const { file, setMetadata } = fileSpy();
    await clearDownloadTokenAtGeneration(file, UNSAFE_GENERATION);
    expect(setMetadata).toHaveBeenCalledOnce();
    expect(setMetadata).toHaveBeenCalledWith(
      { metadata: { [DOWNLOAD_TOKEN_METADATA_KEY]: null } },
      { ifGenerationMatch: UNSAFE_GENERATION },
    );
  });

  it('does not call metadata update when the generation cannot be pinned', async () => {
    const { file, setMetadata } = fileSpy();
    await expect(clearDownloadTokenAtGeneration(file, '')).rejects.toThrow(
      'Storage object generation is unavailable.',
    );
    await expect(clearDownloadTokenAtGeneration(file, 1.5)).rejects.toThrow(
      'Storage object generation is unavailable.',
    );
    expect(setMetadata).not.toHaveBeenCalled();
  });

  it('fails closed on a metadata error and does not retry', async () => {
    const { file, setMetadata } = fileSpy();
    setMetadata.mockRejectedValueOnce(Object.assign(new Error('precondition'), { code: 412 }));
    await expect(clearDownloadTokenAtGeneration(file, '1001')).rejects.toThrow(
      'Could not remove the download token for this object generation.',
    );
    expect(setMetadata).toHaveBeenCalledOnce();
  });
});
