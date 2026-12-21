/**
 * Changing a vendor's contact after creation (security review 2026-12, #360).
 *
 * The contact decides who receives the vendor's assessment link, so firestore.rules
 * no longer lets a browser write it. This is the one way to change it: an
 * administrator of the vendor's own organization, with an audit journal entry
 * written in the same transaction as the change.
 *
 * It does not re-address links that were already issued. An assessment's link
 * stays bound to the address it was sent to until an administrator confirms the
 * new recipient (POST /api/org/portal-link-recipient), which is recorded too.
 */
import type { Request, Response } from 'express';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import type { Firestore } from 'firebase-admin/firestore';
import { ensureAdmin } from '../middleware/requireFirebaseAuth.ts';
import { getAdminDb } from './adminDb.ts';
import {
  commitPreparedMaterialAuditIntent,
  materialAuditEventId,
  prepareMaterialAuditIntent,
} from './audit/materialIntent.ts';
import { inviteSeatUnclaimed, INVITE_SEAT_UNCLAIMED_MESSAGE } from './inviteSeat.ts';
import { requestedWorkspaceId, WorkspaceRefusedError } from './partner/callerWorkspace.ts';

export const CONTACT_NAME_MAX = 120;
export const CONTACT_EMAIL_MAX = 254;

export class VendorContactError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'VendorContactError';
  }
}

export interface VendorContactInput {
  vendorId: string;
  primaryContactEmail: string;
  primaryContactName: string;
}

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** Printable ASCII only: the link flow refuses other addresses, and look-alike letters hide here. */
// Plain ASCII only, and nothing the mail worker would later refuse: no
// brackets, quotes, commas or colons, and well-formed domain labels.
const EMAIL_RE = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])$/;

export function parseVendorContactInput(raw: unknown): VendorContactInput {
  const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const vendorId = text(body.vendorId);
  const primaryContactEmail = text(body.primaryContactEmail).toLowerCase();
  // Control characters never belong in a name; collapse runs of spaces.
  const primaryContactName = text(body.primaryContactName)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!vendorId || vendorId.length > 128 || /[/.\s]/.test(vendorId)) {
    throw new VendorContactError(400, 'invalid_vendor', 'vendorId is invalid.');
  }
  if (!primaryContactEmail) {
    throw new VendorContactError(400, 'invalid_contact', 'A contact email is required.');
  }
  if (primaryContactEmail.length > CONTACT_EMAIL_MAX || !EMAIL_RE.test(primaryContactEmail)) {
    throw new VendorContactError(400, 'invalid_contact', 'The contact email is not valid.');
  }
  if (primaryContactName.length > CONTACT_NAME_MAX) {
    throw new VendorContactError(400, 'invalid_contact', `The contact name can have at most ${CONTACT_NAME_MAX} characters.`);
  }
  return { vendorId, primaryContactEmail, primaryContactName };
}

export interface VendorContactResult {
  vendorId: string;
  changed: boolean;
  primaryContactEmail: string;
  primaryContactName: string;
}

export async function changeVendorContactWithDurableAudit(input: {
  db: Firestore;
  organizationId: string;
  actorId: string;
  contact: VendorContactInput;
  nowIso?: string;
}): Promise<VendorContactResult> {
  const { db, organizationId, actorId, contact } = input;
  const nowIso = input.nowIso || new Date().toISOString();
  const vendorRef = db.collection('vendors').doc(contact.vendorId);

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(vendorRef);
    // One answer for "does not exist" and "belongs to someone else".
    const vendor = snap.exists ? snap.data() || {} : null;
    if (!vendor || String(vendor.organizationId || '') !== organizationId) {
      throw new VendorContactError(404, 'vendor_missing', 'Vendor not found.');
    }
    if (String(vendor.status || '') === 'Archived') {
      throw new VendorContactError(409, 'vendor_archived', 'This vendor is archived. Restore it before changing the contact.');
    }

    const previousEmail = text(vendor.primaryContactEmail).toLowerCase();
    const previousName = text(vendor.primaryContactName);
    const emailChanged = previousEmail !== contact.primaryContactEmail;
    const nameChanged = previousName !== contact.primaryContactName;
    const result = {
      vendorId: contact.vendorId,
      primaryContactEmail: contact.primaryContactEmail,
      primaryContactName: contact.primaryContactName,
    };
    if (!emailChanged && !nameChanged) return { ...result, changed: false };

    const prepared = await prepareMaterialAuditIntent(tx, db, {
      // Every change is its own entry, including a change back to an earlier value.
      eventId: materialAuditEventId([organizationId, 'vendor.contact_changed', contact.vendorId, nowIso]),
      tenantId: organizationId,
      eventType: 'vendor.contact_changed',
      actorId,
      actorType: 'user',
      objectType: 'vendor',
      objectId: contact.vendorId,
      createdAt: nowIso,
      payload: {
        previousContactEmail: previousEmail,
        contactEmail: contact.primaryContactEmail,
        emailChanged,
        nameChanged,
        contactChange: emailChanged ? 'email' : 'name',
      },
    });
    // Two changes in the same millisecond: refuse the second instead of
    // committing a change that has no entry of its own.
    if (prepared.exists) {
      throw new VendorContactError(409, 'try_again', 'Another change was saved at the same moment. Try again.');
    }

    tx.set(
      vendorRef,
      {
        primaryContactEmail: contact.primaryContactEmail,
        primaryContactName: contact.primaryContactName,
        // The journal entry is the record of who changed it and when. No
        // "changed by" field is kept on the vendor: a browser could rewrite it.
        updatedAt: nowIso,
      },
      { merge: true },
    );
    commitPreparedMaterialAuditIntent(tx, prepared);
    return { ...result, changed: true };
  });
}

export interface VendorContactDeps {
  verifyIdToken: (token: string) => Promise<DecodedIdToken>;
  getUser: (uid: string) => Promise<Record<string, unknown> | null>;
  changeContact: (args: {
    organizationId: string;
    actorId: string;
    contact: VendorContactInput;
  }) => Promise<VendorContactResult>;
}

export function liveVendorContactDeps(): VendorContactDeps {
  return {
    async verifyIdToken(token) {
      ensureAdmin();
      return getAuth().verifyIdToken(token);
    },
    async getUser(uid) {
      ensureAdmin();
      const snap = await getAdminDb().collection('users').doc(uid).get();
      return snap.exists ? (snap.data() as Record<string, unknown>) : null;
    },
    async changeContact(args) {
      ensureAdmin();
      return changeVendorContactWithDurableAudit({ db: getAdminDb(), ...args });
    },
  };
}

/** POST /api/org/vendor-contact { vendorId, primaryContactEmail, primaryContactName } */
export async function handleOrgVendorContact(req: Request, res: Response, deps: VendorContactDeps): Promise<void> {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const header = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7).trim() : '';
    if (!token) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    let decoded: DecodedIdToken;
    try {
      decoded = await deps.verifyIdToken(token);
    } catch {
      res.status(401).json({ error: 'Invalid or expired token' });
      return;
    }
    if (decoded.portalAssessmentId !== undefined) {
      res.status(403).json({ error: 'Portal sessions cannot use organization vendor routes' });
      return;
    }
    const user = await deps.getUser(decoded.uid);
    const organizationId = text(user?.organizationId);
    if (!user || !organizationId) {
      res.status(403).json({ error: 'Organization membership required' });
      return;
    }
    // Home organization only. Partner staff act as a member in a client and
    // never change who receives a client's vendor links.
    let requested: string;
    try {
      requested = requestedWorkspaceId(req);
    } catch (err) {
      if (!(err instanceof WorkspaceRefusedError)) throw err;
      res.status(err.status).json({ error: err.message, code: err.code });
      return;
    }
    if (requested && requested !== organizationId) {
      res.status(403).json({ error: 'Only an administrator of the organization can change a vendor contact.', code: 'admin_required' });
      return;
    }
    if (!['admin', 'owner'].includes(text(user.role))) {
      res.status(403).json({ error: 'Only an administrator can change a vendor contact.', code: 'admin_required' });
      return;
    }
    if (inviteSeatUnclaimed(user)) {
      res.status(403).json({ error: INVITE_SEAT_UNCLAIMED_MESSAGE });
      return;
    }

    const contact = parseVendorContactInput(req.body);
    const result = await deps.changeContact({ organizationId, actorId: decoded.uid, contact });
    res.json({ ok: true, ...result });
  } catch (err) {
    if (err instanceof VendorContactError) {
      res.status(err.status).json({ error: err.message, code: err.code });
      return;
    }
    console.error('[vendor-contact] failed', err instanceof Error ? err.name : 'error');
    res.status(500).json({ error: 'Could not change the vendor contact.' });
  }
}
