/**
 * A partner's program plan and what it counts: client organizations connected
 * and one pool of vendors across them (price sheet, December 2026).
 *
 * The plan is the record `partner_plans/{partnerOrgId}`: `{ planId, status: 'active' }`.
 * firestore.rules has no match for that collection, so no browser can read or
 * write it; an operator sets it with the Admin SDK (docs/PLAN_FEATURES.md).
 * A partner with no active record is not counted and works as before.
 */
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { isPartnerPlanId, PARTNER_PLANS, type PartnerPlanDefinition } from '../plans.ts';
import { isSafeWorkspaceId, partnerLinkDocId } from './workspaceAccess.ts';

export const PARTNER_PLAN_COLLECTION = 'partner_plans';
/** A client is rarely connected to more than one partner; more than this are not looked at. */
const PARTNERS_PER_CLIENT_SCAN = 5;
/** Above the largest fixed client limit (Scale, 40); Elite pools are summed up to this many clients. */
export const POOL_CLIENT_SCAN = 300;

type Data = Record<string, unknown>;

export function activePartnerPlan(record: Data | null | undefined): PartnerPlanDefinition | null {
  if (!record || record.status !== 'active' || !isPartnerPlanId(record.planId)) return null;
  return PARTNER_PLANS[record.planId];
}

/** Vendors an organization holds against a pool: its own server-kept meter. */
export function vendorCountOf(org: Data | null | undefined): number {
  const n = org?.vendorCount;
  return typeof n === 'number' && Number.isInteger(n) && n > 0 ? n : 0;
}

export type PartnerPool = { partnerOrgId: string; plan: PartnerPlanDefinition; used: number };

/**
 * The partner pools that cover a client organization, with how many vendors
 * each already holds. Read inside the caller's transaction, so two adds in
 * different clients of one partner cannot both take the last place.
 */
export async function partnerPoolsForClient(tx: Transaction, db: Firestore, clientOrgId: string): Promise<PartnerPool[]> {
  const links = db.collection('partner_links');
  const mine = await tx.get(
    links.where('clientOrgId', '==', clientOrgId).where('status', '==', 'active').limit(PARTNERS_PER_CLIENT_SCAN),
  );
  const pools: PartnerPool[] = [];
  for (const link of mine.docs) {
    const partnerOrgId = String(link.data()?.partnerOrgId || '');
    // Only a link whose fields and id name the same pair, as every server writer makes them.
    if (!isSafeWorkspaceId(partnerOrgId) || link.data()?.clientOrgId !== clientOrgId) continue;
    if (link.id !== partnerLinkDocId(partnerOrgId, clientOrgId)) continue;
    const planSnap = await tx.get(db.collection(PARTNER_PLAN_COLLECTION).doc(partnerOrgId));
    const plan = activePartnerPlan(planSnap.exists ? (planSnap.data() as Data) : null);
    if (!plan) continue;
    const clients = await tx.get(
      links.where('partnerOrgId', '==', partnerOrgId).where('status', '==', 'active').limit(POOL_CLIENT_SCAN),
    );
    const ids = [...new Set(clients.docs.map((d) => String(d.data()?.clientOrgId || '')).filter(isSafeWorkspaceId))];
    let used = 0;
    if (ids.length > 0) {
      const orgs = await tx.getAll(...ids.map((id) => db.collection('organizations').doc(id)));
      for (const org of orgs) used += vendorCountOf(org.exists ? (org.data() as Data) : null);
    }
    pools.push({ partnerOrgId, plan, used });
  }
  return pools;
}
