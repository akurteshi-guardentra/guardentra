import { authoritativeGeneration } from './storageGeneration.ts';

/** Custom metadata key the Storage client uses for a reusable download URL. */
export const DOWNLOAD_TOKEN_METADATA_KEY = 'firebaseStorageDownloadTokens';

export const DOWNLOAD_TOKEN_REMOVAL_FAILED = 'Could not remove the download token for this object generation.';

export class DownloadTokenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DownloadTokenError';
  }
}

export type ObjectMetadataShape = {
  generation?: unknown;
  metadata?: Record<string, unknown> | null;
};

export type DownloadTokenFile = {
  setMetadata: (
    metadata: { metadata: Record<string, null> },
    options: { ifGenerationMatch: string },
  ) => Promise<unknown>;
  getMetadata: () => Promise<unknown>;
};

function metadataRecord(value: unknown): ObjectMetadataShape | null {
  if (Array.isArray(value)) return metadataRecord(value[0]);
  if (!value || typeof value !== 'object') return null;
  return value as ObjectMetadataShape;
}

function tokenKeyAbsent(metadata: Record<string, unknown> | null | undefined): boolean {
  if (metadata == null) return true;
  if (!Object.prototype.hasOwnProperty.call(metadata, DOWNLOAD_TOKEN_METADATA_KEY)) return true;
  return metadata[DOWNLOAD_TOKEN_METADATA_KEY] == null;
}

/**
 * Remove download-token metadata for the generation just observed.
 *
 * Success requires a post-update readback of that same generation with the
 * token key absent. A retained key, a different generation, or a readback
 * error fails closed and does not try another generation. Unrelated metadata
 * keys are left out of the patch so a merge update can keep them.
 *
 * This does not cover the interval between the client upload and this call,
 * and it does not invalidate a bearer URL that was already issued. It also
 * does not cover a later metadata update that puts the key back.
 *
 * The patch is the Cloud Storage unset contract: a null custom-metadata value.
 * firebase-tools 15.35.0 lib/emulator/storage/metadata.js update() (around
 * 160-181) deletes a null custom key and does not store the literal string
 * "null". setDownloadTokensFromCustomMetadata (around 104-116) does not clear
 * its separate downloadTokens list in that case. CloudStorageObjectMetadata
 * (around 293-297) then copies that list back onto this key, so an emulator
 * readback can still show the pre-clear value. A caller must not treat that
 * readback as removal.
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
    throw new DownloadTokenError(DOWNLOAD_TOKEN_REMOVAL_FAILED);
  }
  let readback: unknown;
  try {
    readback = await file.getMetadata();
  } catch (err) {
    if (err instanceof DownloadTokenError) throw err;
    throw new DownloadTokenError(DOWNLOAD_TOKEN_REMOVAL_FAILED);
  }
  const meta = metadataRecord(readback);
  if (authoritativeGeneration(meta?.generation) !== bound || !tokenKeyAbsent(meta?.metadata)) {
    throw new DownloadTokenError(DOWNLOAD_TOKEN_REMOVAL_FAILED);
  }
}
