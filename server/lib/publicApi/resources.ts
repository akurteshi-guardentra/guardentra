/**
 * API for customers and partners (#529), part 3: what the API returns.
 *
 * Read only. Every answer is built from a fixed list of fields; nothing else
 * of a record is read from the database (field mask) or returned. Left out on
 * purpose in this version: vendor answers, evidence files and their names,
 * free-text notes, scores, and the names and email addresses of contacts,
 * reviewers and team members. A vendor's own name is returned.
 *
 * Every read is bound to one workspace: lists filter on `organizationId`, and
 * a single record whose `organizationId` is not the caller's workspace is
 * answered exactly like one that does not exist.
 */
import { FieldPath, type Firestore } from 'firebase-admin/firestore';

type Data = Record<string, unknown>;

export const API_PAGE_DEFAULT = 50;
export const API_PAGE_MAX = 100;

/** Record ids this API accepts in a path, a filter or a cursor. */
const RECORD_ID = /^[A-Za-z0-9_-]{1,128}$/;
export function isApiRecordId(value: unknown): value is string {
  // Ids of the form __x__ are reserved by the database and can never name a record.
  return typeof value === 'string' && RECORD_ID.test(value) && !/^__.*__$/.test(value);
}

export function clampApiLimit(raw: unknown): number {
  if (raw === undefined || raw === '') return API_PAGE_DEFAULT;
  const n = Number.parseInt(String(raw), 10);
  if (!Number.isFinite(n) || n < 1) return API_PAGE_DEFAULT;
  return Math.min(n, API_PAGE_MAX);
}

const str = (value: unknown, max = 300): string | null => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : null;
};
const oneOf = <T extends string>(value: unknown, allowed: readonly T[]): T | null =>
  typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : null;
/** An ISO date-time or calendar day as stored; anything else is left out. */
const when = (value: unknown): string | null => {
  const s = str(value, 40);
  return s && !Number.isNaN(Date.parse(s)) ? s : null;
};

const LEVELS = ['Low', 'Medium', 'High', 'Critical'] as const;
const OUTCOMES = ['approved', 'conditional', 'remediate', 'rejected'] as const;

export const API_VENDOR_FIELDS = [
  'organizationId',
  'name',
  'category',
  'criticality',
  'status',
  'residualRiskLevel',
  'impactLevel',
  'finalRating',
  'nextReviewAt',
  'lastAssessmentAt',
  'createdAt',
  'updatedAt',
] as const;

export const API_ASSESSMENT_FIELDS = [
  'organizationId',
  'vendorId',
  'vendorName',
  'frameworks',
  'status',
  'dueDate',
  'dueAt',
  'progressPct',
  'createdAt',
  'sentAt',
  'completedAt',
  'decisionOutcome',
  'approvalBasis',
  'decidedAt',
  'remediationDueAt',
] as const;

export function apiVendor(id: string, row: Data) {
  return {
    id,
    name: str(row.name),
    category: str(row.category, 80),
    criticality: oneOf(row.criticality, LEVELS),
    status: str(row.status, 40),
    residualRiskLevel: oneOf(row.residualRiskLevel, LEVELS),
    impactLevel: oneOf(row.impactLevel, LEVELS),
    finalRating: oneOf(row.finalRating, LEVELS),
    nextReviewAt: when(row.nextReviewAt),
    lastAssessmentAt: when(row.lastAssessmentAt),
    createdAt: when(row.createdAt),
    updatedAt: when(row.updatedAt),
  };
}

export function apiAssessment(id: string, row: Data) {
  const outcome = oneOf(row.decisionOutcome, OUTCOMES);
  const frameworks = Array.isArray(row.frameworks)
    ? row.frameworks.filter((f): f is string => typeof f === 'string' && /^[a-z0-9_]{1,40}$/.test(f)).slice(0, 30)
    : [];
  const progress = typeof row.progressPct === 'number' && Number.isFinite(row.progressPct)
    ? Math.max(0, Math.min(100, Math.round(row.progressPct)))
    : null;
  return {
    id,
    vendorId: isApiRecordId(row.vendorId) ? row.vendorId : null,
    vendorName: str(row.vendorName),
    frameworks,
    status: str(row.status, 40),
    dueDate: when(row.dueDate) || when(row.dueAt),
    progressPct: progress,
    createdAt: when(row.createdAt),
    sentAt: when(row.sentAt),
    completedAt: when(row.completedAt),
    // Present only once a reviewer has recorded a decision. The residual risk level of a
    // decision is kept apart from the assessment record; the vendor carries the latest one.
    decision: outcome
      ? {
          outcome,
          basis: row.approvalBasis === 'answers_only' ? 'answers_only' : null,
          decidedAt: when(row.decidedAt),
          remediationDueAt: when(row.remediationDueAt),
        }
      : null,
  };
}

export type ApiVendor = ReturnType<typeof apiVendor>;
export type ApiAssessment = ReturnType<typeof apiAssessment>;

export type ApiRow = { id: string; data: Data };
export type ApiListInput = { organizationId: string; limit: number; after: string; vendorId?: string };

export interface ApiDataStore {
  /** Up to `limit` rows of the workspace after the cursor id, in id order, reduced to the field list. */
  listVendors(input: ApiListInput): Promise<ApiRow[]>;
  listAssessments(input: ApiListInput): Promise<ApiRow[]>;
  getVendor(id: string): Promise<Data | null>;
  getAssessment(id: string): Promise<Data | null>;
  getOrganizationName(organizationId: string): Promise<string | null>;
}

export function firestoreApiDataStore(getDb: () => Firestore): ApiDataStore {
  const list = async (collection: string, mask: readonly string[], input: ApiListInput): Promise<ApiRow[]> => {
    let query = getDb().collection(collection).where('organizationId', '==', input.organizationId);
    if (input.vendorId) query = query.where('vendorId', '==', input.vendorId);
    query = query.orderBy(FieldPath.documentId());
    if (input.after) query = query.startAfter(input.after);
    const snap = await query.select(...mask).limit(input.limit).get();
    return snap.docs.map((doc) => ({ id: doc.id, data: (doc.data() as Data) || {} }));
  };
  const one = async (collection: string, mask: readonly string[], id: string): Promise<Data | null> => {
    // One document: read whole, then cut down to the field list before anything else sees it.
    const snap = await getDb().collection(collection).doc(id).get();
    if (!snap.exists) return null;
    const all = (snap.data() as Data) || {};
    const out: Data = {};
    for (const key of mask) if (key in all) out[key] = all[key];
    return out;
  };
  return {
    listVendors: (input) => list('vendors', API_VENDOR_FIELDS, input),
    listAssessments: (input) => list('assessments', API_ASSESSMENT_FIELDS, input),
    getVendor: (id) => one('vendors', API_VENDOR_FIELDS, id),
    getAssessment: (id) => one('assessments', API_ASSESSMENT_FIELDS, id),
    getOrganizationName: async (organizationId) => {
      const snap = await getDb().collection('organizations').doc(organizationId).get();
      const name = snap.exists ? (snap.data() as Data)?.name : null;
      return typeof name === 'string' && name.trim() ? name.trim().slice(0, 120) : null;
    },
  };
}

export type ApiPage<T> = { data: T[]; nextCursor: string | null };

/** Turns limit + 1 rows into a page and the cursor for the next one. */
export function toApiPage<T>(rows: ApiRow[], limit: number, shape: (id: string, row: Data) => T): ApiPage<T> {
  const page = rows.slice(0, limit);
  return {
    data: page.map((row) => shape(row.id, row.data)),
    nextCursor: rows.length > limit && page.length ? page[page.length - 1].id : null,
  };
}
