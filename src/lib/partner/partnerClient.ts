/**
 * Partner (MSP) workspaces, slice P4a: browser side of the partner settings.
 *
 * Talks to /api/partner (slice P2a). The server answers 404 while
 * PARTNER_WORKSPACES_ENABLED is off; that is reported as `available: false`
 * so the card can stay hidden instead of showing an error.
 */
import { authHeaders } from '../authHeaders';
import { fetchOrgLogoPng } from '../orgLogoClient';
import type { ReportBrand } from '../vendor/vendorReportPdf';

export interface PartnerRow {
  partnerOrgId: string;
  /** Empty while the partner has not confirmed: the server does not name it before that. */
  partnerName: string;
  /** `pending` until an admin of the partner company confirms, `declined` if it said no; only `active` has access. */
  status: 'active' | 'pending' | 'declined';
  /** Declined rows only: the partner had confirmed before and ended the connection itself. */
  wasConnected: boolean;
  acceptedAt: string | null;
  staffCount: number;
}

export interface ClientRow {
  clientOrgId: string;
  clientName: string;
  staff: Array<{ uid: string; assignedAt: string | null }>;
}

/** A client that asked for this company as its partner and waits for an answer. */
export interface PartnerRequestRow {
  clientOrgId: string;
  clientName: string;
  requestedAt: string | null;
  /** This company declined an earlier request from the same client. */
  declinedBefore: boolean;
}

export interface WorkspaceRow {
  organizationId: string;
  name: string;
}

export interface PartnerOverview {
  /** The code another company types to accept this company as its partner. Admins only. */
  partnerCode: string | null;
  partners: PartnerRow[];
  clients: ClientRow[];
  requests: PartnerRequestRow[];
  workspaces: WorkspaceRow[];
  /** The partner's program plan and how much of it is used. Null when the company has none. Admins only. */
  partnerPlan: PartnerPlanUse | null;
}

export interface PartnerPlanUse {
  name: string;
  /** `limit` null = no limit. */
  clientOrganizations: { used: number; limit: number | null };
  pooledVendors: { used: number; limit: number };
}

const planCount = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null);

function parsePartnerPlan(raw: unknown): PartnerPlanUse | null {
  const p = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const clients = (p.clientOrganizations && typeof p.clientOrganizations === 'object' ? p.clientOrganizations : {}) as Record<string, unknown>;
  const pool = (p.pooledVendors && typeof p.pooledVendors === 'object' ? p.pooledVendors : {}) as Record<string, unknown>;
  const name = typeof p.name === 'string' ? p.name.slice(0, 40) : '';
  const poolLimit = planCount(pool.limit);
  if (!name || poolLimit === null) return null;
  return {
    name,
    clientOrganizations: { used: planCount(clients.used) ?? 0, limit: planCount(clients.limit) },
    pooledVendors: { used: planCount(pool.used) ?? 0, limit: poolLimit },
  };
}

export type PartnerOverviewResult =
  | { available: true; overview: PartnerOverview }
  | { available: false };

/** Same pattern the server uses for organization ids. */
const CODE = /^[A-Za-z0-9-]{1,128}$/;

/** A pasted code with spaces around it is fine; anything else is refused before any request. */
export function normalizePartnerCode(raw: string): string | null {
  const value = String(raw || '').trim();
  return CODE.test(value) ? value : null;
}

const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const list = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object') : [];

/** A row without a status is from before the confirm step and is active; an unknown status is shown as waiting, never as access. */
function partnerStatus(value: unknown): PartnerRow['status'] {
  if (value === undefined || value === null || value === 'active') return 'active';
  return value === 'declined' ? 'declined' : 'pending';
}

/** Reads the server answer defensively: a missing or odd field never breaks the screen. */
export function parsePartnerOverview(body: unknown): PartnerOverview {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  return {
    partnerPlan: parsePartnerPlan(b.partnerPlan),
    partnerCode: text(b.partnerCode) || null,
    partners: list(b.partners)
      .filter((p) => text(p.partnerOrgId))
      .map((p) => ({
        partnerOrgId: text(p.partnerOrgId),
        status: partnerStatus(p.status),
        wasConnected: partnerStatus(p.status) === 'declined' && p.wasConnected === true,
        partnerName:
          partnerStatus(p.status) === 'active'
            ? text(p.partnerName) || 'Partner organization'
            : partnerStatus(p.status) === 'declined' && p.wasConnected === true
              ? text(p.partnerName)
              : '',
        acceptedAt: text(p.acceptedAt) || null,
        staffCount: typeof p.staffCount === 'number' && p.staffCount >= 0 ? Math.floor(p.staffCount) : 0,
      })),
    clients: list(b.clients)
      .filter((c) => text(c.clientOrgId))
      .map((c) => ({
        clientOrgId: text(c.clientOrgId),
        clientName: text(c.clientName) || 'Client organization',
        staff: list(c.staff)
          .filter((s) => text(s.uid))
          .map((s) => ({ uid: text(s.uid), assignedAt: text(s.assignedAt) || null })),
      })),
    requests: list(b.requests)
      .filter((r) => text(r.clientOrgId))
      .map((r) => ({
        clientOrgId: text(r.clientOrgId),
        clientName: text(r.clientName) || 'Client organization',
        requestedAt: text(r.requestedAt) || null,
        declinedBefore: r.declinedBefore === true,
      })),
    workspaces: list(b.workspaces)
      .filter((w) => text(w.organizationId))
      .map((w) => ({ organizationId: text(w.organizationId), name: text(w.name) || 'Client organization' })),
  };
}

async function errorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: unknown };
    if (typeof body.error === 'string' && body.error.trim()) return body.error;
  } catch {
    /* not JSON */
  }
  return fallback;
}

export async function fetchPartnerOverview(fetcher: typeof fetch = fetch): Promise<PartnerOverviewResult> {
  const headers = await authHeaders();
  // No sign-in token could be fetched (for example a failed refresh). Asking without one would only
  // produce a 401 that says nothing about this person, so it counts as a failed request.
  if (!headers.Authorization) throw new Error('Partner settings could not be loaded.');
  const res = await fetcher('/api/partner/overview', { headers });
  if (res.status === 404) return { available: false };
  if (!res.ok) {
    throw Object.assign(new Error(await errorMessage(res, 'Partner settings could not be loaded.')), {
      status: res.status,
    });
  }
  return { available: true, overview: parsePartnerOverview(await res.json()) };
}

async function post(path: string, body: Record<string, string>, fetcher: typeof fetch): Promise<void> {
  const res = await fetcher(`/api/partner/${path}`, {
    method: 'POST',
    headers: await authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(await errorMessage(res, 'The change could not be saved.'));
  forgetWorkspaceList();
}

export const acceptPartner = (partnerOrgId: string, fetcher: typeof fetch = fetch) =>
  post('links/accept', { partnerOrgId }, fetcher);
export const confirmPartnerRequest = (clientOrgId: string, fetcher: typeof fetch = fetch) =>
  post('links/confirm', { clientOrgId }, fetcher);
export const declinePartnerRequest = (clientOrgId: string, fetcher: typeof fetch = fetch) =>
  post('links/decline', { clientOrgId }, fetcher);
export const removePartner = (partnerOrgId: string, fetcher: typeof fetch = fetch) =>
  post('links/remove', { partnerOrgId }, fetcher);
export const assignPartnerStaff = (clientOrgId: string, uid: string, fetcher: typeof fetch = fetch) =>
  post('memberships/assign', { clientOrgId, uid }, fetcher);
export const unassignPartnerStaff = (clientOrgId: string, uid: string, fetcher: typeof fetch = fetch) =>
  post('memberships/remove', { clientOrgId, uid }, fetcher);

/** "2 people from this partner have access" style line for the client's list. */
export function staffCountLine(count: number): string {
  if (count <= 0) return 'No one from this partner has access yet.';
  return count === 1 ? '1 person from this partner has access.' : `${count} people from this partner have access.`;
}

/**
 * The client workspaces the server lists for this person, for the workspace
 * bar that sits on every page. One request per person per minute at most:
 * pages share the answer, so moving around the product does not use up the
 * /api/partner request limit. A server that is switched off answers "none".
 */
const WORKSPACE_LIST_TTL_MS = 60_000;
let workspaceList: { uid: string; at: number; rows: Promise<WorkspaceRow[]> } | null = null;

export function loadWorkspaceList(uid: string, now: number = Date.now()): Promise<WorkspaceRow[]> {
  if (workspaceList && workspaceList.uid === uid && now - workspaceList.at < WORKSPACE_LIST_TTL_MS) {
    return workspaceList.rows;
  }
  const rows = fetchPartnerOverview().then(
    (result) => (result.available ? result.overview.workspaces : []),
    (error: unknown) => {
      // "Not signed in" and "not allowed" are answers, not failures: this person has no workspace.
      const status = (error as { status?: number } | null)?.status;
      if (status === 401 || status === 403) return [] as WorkspaceRow[];
      throw error;
    },
  );
  const entry = { uid, at: now, rows };
  workspaceList = entry;
  // A failed load is not remembered, so the next page tries again.
  rows.catch(() => {
    if (workspaceList === entry) workspaceList = null;
  });
  return rows;
}

/** Forget the remembered list, after a change to partners or assignments and in tests. */
export function forgetWorkspaceList(): void {
  workspaceList = null;
}

/** One client in the roll-up: counts only, built by the server. */
export interface ClientRollupRow {
  organizationId: string;
  name: string;
  vendors: number;
  toReview: number;
  overdue: number;
  withVendor: number;
  /** The server stopped reading at its limit, so the numbers are a minimum. */
  partial: boolean;
}

export interface ClientRollup {
  clients: ClientRollupRow[];
  /** Clients this person is assigned to that the answer left out. */
  moreClients: number;
}

const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);

/** Reads the server answer defensively, like `parsePartnerOverview`. */
export function parseClientRollup(body: unknown): ClientRollup {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  return {
    clients: list(b.clients)
      .filter((c) => text(c.organizationId))
      .map((c) => ({
        organizationId: text(c.organizationId),
        name: text(c.name) || 'Client organization',
        vendors: count(c.vendors),
        toReview: count(c.toReview),
        overdue: count(c.overdue),
        withVendor: count(c.withVendor),
        partial: c.partial === true,
      })),
    moreClients: count(b.moreClients),
  };
}

/**
 * Counts per client for the signed-in person. A server that is switched off
 * (404), and "not signed in" or "not allowed", all mean "nothing to show".
 */
export async function fetchClientRollup(fetcher: typeof fetch = fetch): Promise<ClientRollup> {
  const headers = await authHeaders();
  if (!headers.Authorization) throw new Error('Client numbers could not be loaded.');
  const res = await fetcher('/api/partner/rollup', { headers });
  if (res.status === 404 || res.status === 401 || res.status === 403) return { clients: [], moreClients: 0 };
  if (!res.ok) throw new Error(await errorMessage(res, 'Client numbers could not be loaded.'));
  return parseClientRollup(await res.json());
}

/** How a partner's reports look in its clients' workspaces. */
export type ReportBrandMode = 'none' | 'cobranded' | 'whitelabel';
export const REPORT_BRAND_CHOICES: Array<{ mode: ReportBrandMode; label: string; hint: string }> = [
  { mode: 'none', label: 'Guardentra only', hint: 'Reports look as they do today.' },
  {
    mode: 'cobranded',
    label: 'Your company with Guardentra',
    hint: 'Your name and logo stand at the top of the report, next to Guardentra.',
  },
  {
    mode: 'whitelabel',
    label: 'Your company only',
    hint: 'Your name and logo only. Guardentra is not named in the report.',
  },
];

const brandMode = (value: unknown): ReportBrandMode =>
  value === 'cobranded' || value === 'whitelabel' ? value : 'none';

export type OwnReportBranding =
  | {
      available: true;
      mode: ReportBrandMode;
      hasLogo: boolean;
      /** Styles the company's partner plan does not include, with the name of the plan that does. */
      needsPlan: Partial<Record<ReportBrandMode, string>>;
    }
  | { available: false };

/** The signed-in admin's own company's choice. `available: false` while the server switch is off. */
export async function fetchOwnReportBranding(fetcher: typeof fetch = fetch): Promise<OwnReportBranding> {
  const headers = await authHeaders();
  if (!headers.Authorization) throw new Error('Report branding could not be loaded.');
  const res = await fetcher('/api/partner/branding', { headers });
  if (res.status === 404) return { available: false };
  if (!res.ok) throw new Error(await errorMessage(res, 'Report branding could not be loaded.'));
  const body = (await res.json()) as { mode?: unknown; hasLogo?: unknown; needsPlan?: unknown };
  const raw = (body.needsPlan && typeof body.needsPlan === 'object' ? body.needsPlan : {}) as Record<string, unknown>;
  const needsPlan: Partial<Record<ReportBrandMode, string>> = {};
  for (const mode of ['cobranded', 'whitelabel'] as const) {
    const plan = text(raw[mode]).trim();
    if (plan) needsPlan[mode] = plan.slice(0, 40);
  }
  return { available: true, mode: brandMode(body.mode), hasLogo: body.hasLogo === true, needsPlan };
}

export const saveReportBranding = (mode: ReportBrandMode, fetcher: typeof fetch = fetch) =>
  post('branding', { mode }, fetcher);

export const REPORT_BRAND_LOAD_ERROR =
  'The report style of your partner could not be checked, so no report was made. Try again.';

/**
 * The partner brand for a report made now in `organizationId`, or null for a
 * plain Guardentra report. A server that is switched off (404) means no brand.
 * Any other failure throws: a report that should carry the partner's name only
 * must not be handed out under Guardentra's because a request failed.
 */
export async function fetchReportBrand(
  organizationId: string,
  fetcher: typeof fetch = fetch,
  loadLogo: typeof fetchOrgLogoPng = fetchOrgLogoPng,
  retryDelayMs = 1500,
): Promise<ReportBrand | null> {
  const headers = await authHeaders();
  if (!headers.Authorization) throw new Error(REPORT_BRAND_LOAD_ERROR);
  const ask = async (): Promise<Response | null> => {
    try {
      return await fetcher(`/api/partner/report-branding?organizationId=${encodeURIComponent(organizationId)}`, { headers });
    } catch {
      return null;
    }
  };
  let res = await ask();
  // One more try after a short wait when the server was busy or unreachable.
  if (!res || res.status === 429 || res.status >= 500) {
    await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    res = await ask();
  }
  if (!res) throw new Error(REPORT_BRAND_LOAD_ERROR);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(REPORT_BRAND_LOAD_ERROR);
  const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) throw new Error(REPORT_BRAND_LOAD_ERROR);
  const mode = brandMode(body.mode);
  const partnerName = text(body.partnerName).trim();
  if (mode === 'none' || !partnerName) return null;
  // The server hands out only the partner organization's own stored logo; the loader
  // accepts only a logo address of this application. Without one the name is printed alone.
  const partnerLogoPng = await loadLogo(body.logoPath);
  return { mode, partnerName, partnerLogoPng };
}
