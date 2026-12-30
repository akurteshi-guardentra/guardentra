/**
 * Partner (MSP) report branding: co-branded and white-label vendor reports.
 *
 * A partner organization chooses how the PDF vendor report looks in the client
 * workspaces it works in:
 *  - `none`: the report is Guardentra's, as before.
 *  - `cobranded`: the partner's name and logo stand beside Guardentra's name.
 *  - `whitelabel`: the partner's name and logo only; Guardentra is not named.
 *
 * The choice lives in `partner_branding/{partnerOrgId}`, which only this server
 * writes (firestore.rules has no match for it, so every client read and write
 * is denied). It changes how a report looks and nothing about who may see what:
 * the answer below is given only to a person who may already act in the
 * organization the report is for.
 *
 * Whose brand a report carries:
 *  - made by partner staff acting in a client workspace: that partner's;
 *  - made by the client's own people: the client's one active partner that has
 *    branding on. With two or more such partners the report stays unbranded,
 *    because the server cannot tell which of them the report is for.
 *
 * Plans (docs/PLAN_FEATURES.md): co-branded reports are part of the Growth partner
 * plan and up, white-label reports of Scale and up (`partner_plans/{partnerOrgId}`,
 * set by an operator). Saving a style the plan does not include is refused. When a
 * report is made, a stored style the plan no longer covers falls back to the next
 * plainer one it does cover, without an error. No active plan: Guardentra only.
 *
 * Switch: PARTNER_REPORT_BRANDING_ENABLED, on top of PARTNER_WORKSPACES_ENABLED.
 * Off: the routes answer 404 and every report is Guardentra's.
 */
import { safeOrgLogoPath } from '../../../src/lib/orgLogo.ts';
import {
  PARTNER_LIST_LIMIT,
  fail,
  isResult,
  loadCaller,
  orgName,
  type PartnerResult,
  type PartnerStore,
} from './partnerAdmin.ts';
import { partnerPlanAllowsFeature, type PartnerPlanFeature, type PartnerPlanFeatureDecision } from '../plans.ts';
import { activePartnerPlan } from './partnerPlan.ts';
import {
  isSafeWorkspaceId,
  resolveWorkspaceAccess,
  type OrgMembershipRecord,
  type PartnerLinkRecord,
} from './workspaceAccess.ts';

type Data = Record<string, unknown>;
type Principal = { uid?: unknown; portalAssessmentId?: unknown };

export const PARTNER_BRANDING_COLLECTION = 'partner_branding';
export const REPORT_BRAND_MODES = ['none', 'cobranded', 'whitelabel'] as const;
export type ReportBrandMode = (typeof REPORT_BRAND_MODES)[number];

/** Server switch. Off unless set to "true" (case and surrounding spaces ignored). */
export function partnerReportBrandingEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return (env.PARTNER_REPORT_BRANDING_ENABLED || '').trim().toLowerCase() === 'true';
}

/** Anything but the two known brand modes reads as `none`. */
export function reportBrandMode(value: unknown): ReportBrandMode {
  return value === 'cobranded' || value === 'whitelabel' ? value : 'none';
}

/** The partner plan extra each style needs. `none` needs nothing. */
const STYLE_FEATURE: Record<Exclude<ReportBrandMode, 'none'>, PartnerPlanFeature> = {
  cobranded: 'cobrandedReports',
  whitelabel: 'whiteLabelReports',
};

/** The partner's active program plan id, or null. A store that cannot read plans counts as no plan. */
async function planIdOf(store: PartnerStore, partnerOrgId: string): Promise<string | null> {
  const record = store.getPartnerPlan ? await store.getPartnerPlan(partnerOrgId) : null;
  return activePartnerPlan(record)?.id ?? null;
}

function styleDecision(planId: string | null, mode: ReportBrandMode): PartnerPlanFeatureDecision | null {
  return mode === 'none' ? null : partnerPlanAllowsFeature(planId, STYLE_FEATURE[mode]);
}

/** The stored style as the plan covers it today: white-label falls back to co-branded, then to none. */
export function styleThePlanCovers(planId: string | null, stored: ReportBrandMode): ReportBrandMode {
  if (stored === 'whitelabel' && !styleDecision(planId, 'whitelabel')?.allowed) stored = 'cobranded';
  if (stored === 'cobranded' && !styleDecision(planId, 'cobranded')?.allowed) stored = 'none';
  return stored;
}

export interface BrandingStore {
  getBranding(partnerOrgId: string): Promise<Data | null>;
  setBranding(partnerOrgId: string, data: Data): Promise<void>;
}

export interface ReportBrandingDeps {
  store: PartnerStore;
  branding: BrandingStore;
  /** Both switches on. */
  enabled: boolean;
  now?: () => Date;
}

const NOT_FOUND = () => fail(404, 'Not found.', 'partner_report_branding_disabled');
const NO_BRAND = { mode: 'none', partnerName: null, logoPath: null } as const;

/** The caller's own organization's choice. Admins only: it is a setting of the partner organization. */
export async function ownReportBranding(principal: Principal, deps: ReportBrandingDeps): Promise<PartnerResult> {
  if (!deps.enabled) return NOT_FOUND();
  const caller = await loadCaller(deps.store, principal);
  if (isResult(caller)) return caller;
  if (!caller.isAdmin) return fail(403, 'Only an organization admin can do this.', 'admin_required');
  const [record, org, planId] = await Promise.all([
    deps.branding.getBranding(caller.organizationId),
    deps.store.getOrganization(caller.organizationId),
    planIdOf(deps.store, caller.organizationId),
  ]);
  return {
    status: 200,
    body: {
      // The choice as stored, so the admin sees what was picked even if the plan no longer covers it.
      mode: reportBrandMode(record?.reportMode),
      // For each style the plan does not include: the plan that does.
      needsPlan: Object.fromEntries(
        (['cobranded', 'whitelabel'] as const)
          .map((mode) => [mode, styleDecision(planId, mode)] as const)
          .filter(([, d]) => d && !d.allowed)
          .map(([mode, d]) => [mode, d!.requiredPlanName]),
      ),
      // So the screen can say that a report without a logo shows the name only.
      hasLogo: Boolean(safeOrgLogoPath(org?.logoUrl, caller.organizationId)),
    },
  };
}

/** A partner admin sets the report branding of the partner organization. */
export async function setReportBranding(
  principal: Principal,
  body: { mode?: unknown },
  deps: ReportBrandingDeps,
): Promise<PartnerResult> {
  if (!deps.enabled) return NOT_FOUND();
  const caller = await loadCaller(deps.store, principal);
  if (isResult(caller)) return caller;
  if (!caller.isAdmin) return fail(403, 'Only an organization admin can do this.', 'admin_required');
  if (typeof body.mode !== 'string' || !(REPORT_BRAND_MODES as readonly string[]).includes(body.mode)) {
    return fail(400, 'Choose one of the listed report styles.', 'invalid_mode');
  }
  const decision = styleDecision(await planIdOf(deps.store, caller.organizationId), body.mode as ReportBrandMode);
  if (decision && !decision.allowed) {
    // Same answer shape as every plan refusal (PartnerPlanFeatureError).
    return {
      status: 403,
      body: {
        error: `${decision.label} is part of the ${decision.requiredPlanName} partner plan.`,
        code: 'plan_feature_required',
        feature: decision.feature,
        requiredPlan: decision.requiredPlanId,
      },
    };
  }
  await deps.branding.setBranding(caller.organizationId, {
    organizationId: caller.organizationId,
    reportMode: body.mode,
    updatedAt: (deps.now ? deps.now() : new Date()).toISOString(),
    updatedBy: caller.uid,
  });
  return { status: 200, body: { mode: body.mode } };
}

async function brandOf(partnerOrgId: string, deps: ReportBrandingDeps): Promise<Data | null> {
  if (!isSafeWorkspaceId(partnerOrgId)) return null;
  const stored = reportBrandMode((await deps.branding.getBranding(partnerOrgId))?.reportMode);
  if (stored === 'none') return null;
  const mode = styleThePlanCovers(await planIdOf(deps.store, partnerOrgId), stored);
  if (mode === 'none') return null;
  const org = await deps.store.getOrganization(partnerOrgId);
  // A partner organization that cannot be read is not named from a guess.
  // Nor is a report branded with a blank name: it would be a report from nobody.
  if (!org || typeof org.name !== 'string' || !org.name.trim()) return null;
  return {
    mode,
    partnerName: orgName(org).trim(),
    // Only a logo this server stored for the partner organization itself.
    logoPath: safeOrgLogoPath(org.logoUrl, partnerOrgId),
  };
}

/**
 * The brand a report made now in `organizationId` carries. The caller must be
 * allowed to act there (home member, or assigned partner staff with an active
 * link); anyone else gets the same refusal as for an organization that does
 * not exist.
 */
export async function reportBrandingFor(
  principal: Principal,
  query: { organizationId?: unknown },
  deps: ReportBrandingDeps,
): Promise<PartnerResult> {
  if (!deps.enabled) return NOT_FOUND();
  const caller = await loadCaller(deps.store, principal);
  if (isResult(caller)) return caller;
  // Named once, as text, or not at all (the caller's own organization). Anything else is refused.
  if (query.organizationId !== undefined && typeof query.organizationId !== 'string') {
    return fail(403, 'You do not have access to that workspace.', 'workspace_refused');
  }
  const requested = (query.organizationId || '').trim();
  const access = await resolveWorkspaceAccess({
    uid: caller.uid,
    homeOrganizationId: caller.organizationId,
    requestedOrganizationId: requested,
    enabled: true,
    loadMembership: (id) => deps.store.getMembership(id) as Promise<OrgMembershipRecord | null>,
    loadPartnerLink: (id) => deps.store.getLink(id) as Promise<PartnerLinkRecord | null>,
  });
  if (!access.allowed) return fail(403, 'You do not have access to that workspace.', 'workspace_refused');

  if (access.via === 'partner') {
    return { status: 200, body: (await brandOf(access.partnerOrgId, deps)) || { ...NO_BRAND } };
  }
  const home = caller.organizationId;
  const links = (await deps.store.listLinksByClient(home, PARTNER_LIST_LIMIT)).filter(
    (link) => link.clientOrgId === home && link.status === 'active' && isSafeWorkspaceId(link.partnerOrgId),
  );
  const brands = (await Promise.all(links.map((link) => brandOf(String(link.partnerOrgId), deps)))).filter(
    (b): b is Data => b !== null,
  );
  return { status: 200, body: brands.length === 1 ? brands[0] : { ...NO_BRAND } };
}
