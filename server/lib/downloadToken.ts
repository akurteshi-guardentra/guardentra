import { authoritativeGeneration } from './storageGeneration.ts';

/** Custom metadata key the Storage client uses for a reusable download URL. */
export const DOWNLOAD_TOKEN_METADATA_KEY = 'firebaseStorageDownloadTokens';

export class DownloadTokenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DownloadTokenError';
  }
}

export type DownloadTokenFile = {
  setMetadata: (
    metadata: { metadata: Record<string, null> },
    options: { ifGenerationMatch: string },
  ) => Promise<unknown>;
};

/**
 * Remove download-token metadata for the generation just observed.
 *
 * This does not cover the interval between the client upload and this call,
 * and it does not invalidate a bearer URL that was already issued. A missing
 * generation or any metadata error fails closed. Callers must not treat the
 * object as accepted when this throws.
 */
export async function clearDownloadTokenAtGeneration(
  file: DownloadTokenFile,
  generation: unknown,
): Promise<void> {
  const bound = authoritativeGeneration(generation);
  if (!bound) {
    throw new DownloadTokenError('Storage object generation is unavailable.');
  }
  try {
    await file.setMetadata(
      { metadata: { [DOWNLOAD_TOKEN_METADATA_KEY]: null } },
      { ifGenerationMatch: bound },
    );
  } catch (err) {
    if (err instanceof DownloadTokenError) throw err;
    throw new DownloadTokenError('Could not remove the download token for this object generation.');
  }
}
