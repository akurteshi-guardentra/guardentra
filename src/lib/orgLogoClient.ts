import { useEffect, useState } from 'react';
import { doc, getDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { authHeaders } from './authHeaders';
import {
  ORG_LOGO_ACCEPTED_TYPES,
  ORG_LOGO_FALLBACK_DIMENSION,
  ORG_LOGO_MAX_DIMENSION,
  ORG_LOGO_MAX_FILE_BYTES,
  safeOrgLogoPath,
} from './orgLogo';

/** Browser side of the company logo (#359): upload, remove, and read for display. */

const CHANGED_EVENT = 'guardentra:org-branding-changed';

export type OrgBranding = { name: string; logoUrl: string | null };

export class OrgLogoUploadError extends Error {}

/** Why this file cannot be uploaded, or '' when it can. Checked again on the server. */
export function orgLogoFileProblem(file: { type: string; size: number }): string {
  if (!(ORG_LOGO_ACCEPTED_TYPES as readonly string[]).includes(file.type)) {
    return 'Choose a PNG or JPG image.';
  }
  if (file.size > ORG_LOGO_MAX_FILE_BYTES) return 'The logo file must be 5 MB or smaller.';
  if (file.size === 0) return 'That file is empty.';
  return '';
}

async function readError(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: unknown };
    if (typeof body.error === 'string' && body.error) return body.error;
  } catch {
    /* not JSON */
  }
  return fallback;
}

function announce(branding: Partial<OrgBranding>): void {
  window.dispatchEvent(new CustomEvent(CHANGED_EVENT, { detail: branding }));
}

/** Tell the app header that the company name changed in Settings. */
export function announceOrgName(name: string): void {
  announce({ name });
}

/**
 * Redraws the chosen image in this browser as a PNG no longer than `maxDimension`
 * on its long side. The server only ever receives this redrawn copy, never the
 * chosen file, so it has no need to read image formats a stranger can craft.
 */
export async function renderLogoPng(file: Blob, maxDimension: number): Promise<Blob> {
  const unreadable = () => new OrgLogoUploadError('That file could not be read as an image.');
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw unreadable();
  }
  try {
    if (!bitmap.width || !bitmap.height) throw unreadable();
    const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw unreadable();
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!png) throw unreadable();
    return png;
  } finally {
    bitmap.close();
  }
}

type UploadDeps = { render?: (file: Blob, maxDimension: number) => Promise<Blob> };

/** Uploads the logo and returns its new address on this site. */
export async function uploadOrgLogo(file: File, deps: UploadDeps = {}): Promise<string> {
  const problem = orgLogoFileProblem(file);
  if (problem) throw new OrgLogoUploadError(problem);
  const render = deps.render || renderLogoPng;
  const send = async (maxDimension: number) =>
    fetch('/api/org/logo', {
      method: 'POST',
      headers: await authHeaders({ 'Content-Type': 'image/png' }),
      body: await render(file, maxDimension),
    });
  let res = await send(ORG_LOGO_MAX_DIMENSION);
  if (res.status === 413) {
    // A very detailed picture can be too big to store at full size; a smaller one always fits.
    res = await send(ORG_LOGO_FALLBACK_DIMENSION);
  }
  if (!res.ok) {
    throw new OrgLogoUploadError(
      await readError(res, 'Could not save the logo. Check your connection and try again.'),
    );
  }
  const body = (await res.json()) as { logoUrl?: unknown };
  const logoUrl = safeOrgLogoPath(body.logoUrl);
  if (!logoUrl) throw new OrgLogoUploadError('Could not save the logo. Please try again.');
  announce({ logoUrl });
  return logoUrl;
}

export async function removeOrgLogo(): Promise<void> {
  const res = await fetch('/api/org/logo', { method: 'DELETE', headers: await authHeaders() });
  if (!res.ok) {
    throw new OrgLogoUploadError(
      await readError(res, 'Could not remove the logo. Check your connection and try again.'),
    );
  }
  announce({ logoUrl: null });
}

/** The logo's PNG bytes for the PDF report, or undefined when there is none or it fails. */
export async function fetchOrgLogoPng(
  logoUrl: unknown,
  organizationId?: string | null,
): Promise<Uint8Array | undefined> {
  const path = safeOrgLogoPath(logoUrl, organizationId);
  if (!path) return undefined;
  try {
    const res = await fetch(path);
    if (!res.ok) return undefined;
    return new Uint8Array(await res.arrayBuffer());
  } catch {
    return undefined;
  }
}

/**
 * The signed-in company's name and logo for the app header. One read when the
 * app opens, then kept current by the Settings card. Never throws: the header
 * simply shows no company mark when the read fails.
 */
export function useOrgBranding(organizationId: string | null | undefined): OrgBranding | null {
  const [branding, setBranding] = useState<OrgBranding | null>(null);

  useEffect(() => {
    setBranding(null);
    if (!organizationId) return;
    let cancelled = false;
    void getDoc(doc(db, 'organizations', organizationId))
      .then((snap) => {
        if (cancelled) return;
        const data = snap.data() || {};
        setBranding({
          name: typeof data.name === 'string' ? data.name.trim() : '',
          logoUrl: safeOrgLogoPath(data.logoUrl, organizationId),
        });
      })
      .catch(() => {
        /* no company mark */
      });
    const onChanged = (event: Event) => {
      const detail = (event as CustomEvent<Partial<OrgBranding>>).detail || {};
      setBranding((current) => ({
        name: typeof detail.name === 'string' ? detail.name : current?.name || '',
        logoUrl:
          'logoUrl' in detail
            ? safeOrgLogoPath(detail.logoUrl, organizationId)
            : current?.logoUrl || null,
      }));
    };
    window.addEventListener(CHANGED_EVENT, onChanged);
    return () => {
      cancelled = true;
      window.removeEventListener(CHANGED_EVENT, onChanged);
    };
  }, [organizationId]);

  return branding;
}
