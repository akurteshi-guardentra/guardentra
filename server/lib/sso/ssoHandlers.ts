import type { Request, Response } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { HttpError, requireVerifiedToken } from '../evidenceAccess.ts';
import { PlanFeatureError } from '../planFeatures.ts';
import {
  acsUrlFor,
  domainRecordValue,
  emailDomain,
  isSsoProviderId,
  newDomainToken,
  newProviderId,
  parseDomainInput,
  parseProviderInput,
  spEntityIdFor,
  txtRecordsProveDomain,
  type SsoSettings,
} from './ssoPolicy.ts';
import {
  SSO_NOT_ADMIN_MESSAGE,
  type SsoIdentityPlatform,
  type SsoMemberView,
  type SsoStore,
  type TxtLookup,
} from './ssoStore.ts';

/**
 * Single sign-on (issue 532): the HTTP handlers. Each one verifies the caller's
 * ID token itself; nothing here trusts a value from the request body to decide
 * who the caller is or which workspace they belong to.
 */

export type SsoDeps = {
  verifyIdToken: (token: string) => Promise<DecodedIdToken>;
  store: SsoStore;
  identity: SsoIdentityPlatform;
  lookupTxt: TxtLookup;
  now: () => Date;
  env: NodeJS.Dict<string | undefined>;
};

function fail(res: Response, err: unknown, fallback: string, label: string): void {
  if (err instanceof PlanFeatureError) {
    // The shared answer of every paid feature: 403 with code plan_feature_required.
    res.status(err.status).json(err.body());
    return;
  }
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  // Never the error text: it can carry provider details. The name and code are enough to find it.
  console.error(`[sso] ${label} failed`, err instanceof Error ? err.name : 'error', (err as { code?: unknown } | null)?.code || '');
  res.status(500).json({ error: fallback });
}

async function requireOrgPrincipal(req: Request, deps: Pick<SsoDeps, 'verifyIdToken'>): Promise<DecodedIdToken> {
  const decoded = await requireVerifiedToken(req, deps);
  // A vendor's portal session learns nothing about these routes.
  if (decoded.portalAssessmentId !== undefined || !decoded.uid) throw new HttpError(404, 'Not found.');
  return decoded;
}

async function requireAdmin(deps: Pick<SsoDeps, 'store'>, uid: string): Promise<SsoMemberView> {
  const view = await deps.store.readForMember(uid);
  if (!view || view.role !== 'admin') throw new HttpError(403, SSO_NOT_ADMIN_MESSAGE);
  return view;
}

async function requireAdminView(deps: Pick<SsoDeps, 'store'>, uid: string): Promise<SsoMemberView> {
  const view = await requireAdmin(deps, uid);
  if (!view.plan.allowed) throw new PlanFeatureError(view.plan);
  return view;
}

export type SsoAdminView = {
  isAdmin: true;
  included: boolean;
  domain: string | null;
  domainStatus: 'pending' | 'verified' | null;
  dnsRecord: { type: 'TXT'; host: string; value: string } | null;
  providerId: string | null;
  spEntityId: string | null;
  acsUrl: string | null;
  idpEntityId: string | null;
  ssoUrl: string | null;
  certificates: { fingerprint: string; expiresAt: string }[];
  state: 'ready' | 'on' | 'off' | null;
};

export type SsoMemberSettingsView = {
  isAdmin: false;
  /** True while the workspace has company sign-in switched on. */
  on: boolean;
  providerId: string | null;
};

export function adminView(
  settings: SsoSettings,
  included: boolean,
  env: NodeJS.Dict<string | undefined>,
): SsoAdminView {
  const domain = settings.domain || null;
  const connected = Boolean(settings.providerId && settings.idpEntityId);
  return {
    isAdmin: true,
    included,
    domain,
    domainStatus: settings.domainStatus || null,
    dnsRecord:
      domain && settings.domainToken
        ? { type: 'TXT', host: domain, value: domainRecordValue(settings.domainToken) }
        : null,
    providerId: connected ? settings.providerId || null : null,
    spEntityId: settings.spEntityId || null,
    acsUrl: acsUrlFor(env),
    idpEntityId: settings.idpEntityId || null,
    ssoUrl: settings.ssoUrl || null,
    certificates: Array.isArray(settings.certificates) ? settings.certificates : [],
    state: connected ? settings.state || 'ready' : null,
  };
}

/** GET /api/sso/settings */
export async function handleSsoSettingsRead(req: Request, res: Response, deps: SsoDeps): Promise<void> {
  try {
    const decoded = await requireOrgPrincipal(req, deps);
    const view = await deps.store.readForMember(decoded.uid);
    if (!view) throw new HttpError(403, 'Not a member of a workspace.');
    res.setHeader('Cache-Control', 'no-store');
    if (view.role === 'admin') {
      const included = view.plan.allowed;
      // A workspace without the plan sees that the feature exists, and nothing stored;
      // unless a provider is still connected and not switched off from an earlier plan
      // (on, or saved and never switched on): then it sees that, to switch it off.
      const stillOn =
        !included && isSsoProviderId(view.settings.providerId) && Boolean(view.settings.idpEntityId) && view.settings.state !== 'off';
      res.json(adminView(included || stillOn ? view.settings : {}, included, deps.env));
      return;
    }
    const on = view.settings.state === 'on' && isSsoProviderId(view.settings.providerId);
    res.json({ isAdmin: false, on, providerId: on ? view.settings.providerId! : null } satisfies SsoMemberSettingsView);
  } catch (err) {
    fail(res, err, 'Could not load the setting.', 'settings read');
  }
}

/** POST /api/sso/settings/domain { domain } */
export async function handleSsoDomainSet(req: Request, res: Response, deps: SsoDeps): Promise<void> {
  try {
    const decoded = await requireOrgPrincipal(req, deps);
    const domain = parseDomainInput(req.body?.domain);
    const settings = await deps.store.setDomain({
      actorUid: decoded.uid,
      domain,
      token: newDomainToken(),
      at: deps.now().toISOString(),
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json(adminView(settings, true, deps.env));
  } catch (err) {
    fail(res, err, 'Could not save the domain.', 'domain set');
  }
}

/** POST /api/sso/settings/domain/check */
export async function handleSsoDomainCheck(req: Request, res: Response, deps: SsoDeps): Promise<void> {
  try {
    const decoded = await requireOrgPrincipal(req, deps);
    const view = await requireAdminView(deps, decoded.uid);
    const { domain, domainToken, domainStatus } = view.settings;
    if (!domain || !domainToken) throw new HttpError(409, 'Type your email domain first.');
    res.setHeader('Cache-Control', 'no-store');
    if (domainStatus === 'verified') {
      res.json(adminView(view.settings, true, deps.env));
      return;
    }
    let records: string[][];
    try {
      records = await deps.lookupTxt(domain);
    } catch {
      throw new HttpError(503, 'The domain could not be looked up right now. Try again in a minute.');
    }
    if (!txtRecordsProveDomain(records, domainToken)) {
      throw new HttpError(
        409,
        'The record is not visible yet. A new DNS record can take up to an hour to appear. Check the value, then try again.',
      );
    }
    const settings = await deps.store.confirmDomain({
      actorUid: decoded.uid,
      domain,
      token: domainToken,
      newProviderId: newProviderId(),
      spEntityIdFor: (providerId) => spEntityIdFor(providerId, deps.env.PUBLIC_APP_URL),
      at: deps.now().toISOString(),
    });
    console.info('[sso] domain confirmed', { by: decoded.uid });
    res.json(adminView(settings, true, deps.env));
  } catch (err) {
    fail(res, err, 'Could not check the domain.', 'domain check');
  }
}

/** POST /api/sso/settings/provider { idpEntityId, ssoUrl, certificate } */
export async function handleSsoProviderSave(req: Request, res: Response, deps: SsoDeps): Promise<void> {
  try {
    const decoded = await requireOrgPrincipal(req, deps);
    const input = parseProviderInput(req.body, deps.now());
    const acsUrl = acsUrlFor(deps.env);
    if (!acsUrl) throw new HttpError(503, 'Company sign-in is not available on this server.');
    // Checked before the identity service is called; the store checks again in its transaction.
    await requireAdminView(deps, decoded.uid);
    const at = deps.now().toISOString();
    const reserved = await deps.store.reserveProvider({
      actorUid: decoded.uid,
      newProviderId: newProviderId(),
      spEntityIdFor: (providerId) => spEntityIdFor(providerId, deps.env.PUBLIC_APP_URL),
      at,
    });
    try {
      await deps.identity.upsertSamlProvider({
        providerId: reserved.providerId,
        // Shown only in Google's console. The domain is public; the workspace id is not put here.
        displayName: `Guardentra company sign-in (${reserved.domain})`.slice(0, 100),
        idpEntityId: input.idpEntityId,
        ssoUrl: input.ssoUrl,
        certificates: input.certificates,
        spEntityId: reserved.spEntityId,
        acsUrl,
        // New details never bring back a sign-in the administrator switched off.
        enabled: !reserved.switchedOff,
      });
    } catch (err) {
      console.error('[sso] identity service refused the provider', (err as { code?: unknown } | null)?.code || 'error');
      throw new HttpError(502, 'The sign-in provider could not be saved. Check the details and try again.');
    }
    let settings: SsoSettings;
    try {
      settings = await deps.store.saveProvider({
        actorUid: decoded.uid,
        providerId: reserved.providerId,
        idpEntityId: input.idpEntityId,
        ssoUrl: input.ssoUrl,
        certificates: input.summaries,
        at,
      });
    } catch (err) {
      // The identity service already has the new details and our record and the journal
      // do not. Saving again repairs it; say so, and leave a line that can be found.
      console.error('[sso] provider changed at the identity service but not recorded', {
        by: decoded.uid,
        reason: err instanceof HttpError || err instanceof PlanFeatureError ? err.status : (err as { code?: unknown } | null)?.code || 'error',
      });
      throw new HttpError(
        err instanceof PlanFeatureError ? err.status : err instanceof HttpError && err.status < 500 ? err.status : 503,
        'The sign-in provider was not saved completely. Open Settings again and save the details once more.',
      );
    }
    console.info('[sso] provider saved', { by: decoded.uid });
    res.setHeader('Cache-Control', 'no-store');
    res.json(adminView(settings, true, deps.env));
  } catch (err) {
    fail(res, err, 'Could not save the sign-in provider.', 'provider save');
  }
}

/** POST /api/sso/settings/state { on: boolean } */
export async function handleSsoState(req: Request, res: Response, deps: SsoDeps): Promise<void> {
  try {
    const decoded = await requireOrgPrincipal(req, deps);
    // Only a plain true or false: "yes", 1 or "true" must never open sign-in.
    if (typeof req.body?.on !== 'boolean') throw new HttpError(400, 'The setting is not valid.');
    const on: boolean = req.body.on;
    // Switching off needs no plan: a workspace that left Enterprise can still close this door.
    const view = on ? await requireAdminView(deps, decoded.uid) : await requireAdmin(deps, decoded.uid);
    const providerId = view.settings.providerId;
    if (!isSsoProviderId(providerId) || !view.settings.idpEntityId) {
      throw new HttpError(409, 'Connect your sign-in provider first.');
    }
    const at = deps.now().toISOString();
    const serviceFailed = () =>
      new HttpError(502, on ? 'Company sign-in could not be switched on. Try again.' : 'Company sign-in could not be switched off completely. Try again.');
    let settings: SsoSettings;
    if (on) {
      // The provider entry first: sign-in is never announced before it can work.
      try {
        await deps.identity.setProviderEnabled(providerId, true);
      } catch (err) {
        console.error('[sso] identity service refused the switch', (err as { code?: unknown } | null)?.code || 'error');
        throw serviceFailed();
      }
      try {
        settings = await deps.store.setState({ actorUid: decoded.uid, on: true, at });
      } catch (err) {
        // Our record refused (the plan or the role went a moment ago). An entry that was
        // switched off must not stay enabled at the service because of this attempt.
        if (view.settings.state === 'off') {
          await deps.identity.setProviderEnabled(providerId, false).catch(() => {
            console.error('[sso] could not disable the entry again after a refused switch-on', { by: decoded.uid });
          });
        }
        throw err;
      }
    } else {
      // Our own record first: from this moment nobody new is let in, whatever the service answers.
      settings = await deps.store.setState({ actorUid: decoded.uid, on: false, at });
      try {
        await deps.identity.setProviderEnabled(providerId, false);
      } catch (err) {
        console.error('[sso] identity service refused the switch', (err as { code?: unknown } | null)?.code || 'error');
        throw serviceFailed();
      }
    }
    console.info('[sso] state changed', { by: decoded.uid, on });
    res.setHeader('Cache-Control', 'no-store');
    res.json(adminView(settings, view.plan.allowed, deps.env));
  } catch (err) {
    fail(res, err, 'Could not change the setting.', 'state');
  }
}

/**
 * POST /api/sso/discover { email }
 * Open on purpose: the sign-in page asks before anyone is signed in. Answers only
 * whether the address's domain has company sign-in switched on, and through which entry.
 */
export async function handleSsoDiscover(req: Request, res: Response, deps: Pick<SsoDeps, 'store'>): Promise<void> {
  try {
    const domain = emailDomain(req.body?.email);
    res.setHeader('Cache-Control', 'no-store');
    if (!domain) {
      res.json({ available: false });
      return;
    }
    const record = await deps.store.getDomainRecord(domain);
    if (record?.open === true && isSsoProviderId(record.providerId)) {
      res.json({ available: true, providerId: record.providerId });
      return;
    }
    res.json({ available: false });
  } catch (err) {
    fail(res, err, 'Company sign-in could not be looked up. Try again.', 'discover');
  }
}

/**
 * POST /api/sso/complete
 * Called by the browser right after a sign-in through a company provider, when the
 * person has no profile yet. Nothing is taken from the request body: the session
 * comes from the verified token, the address the provider stated from the account.
 */
export async function handleSsoComplete(req: Request, res: Response, deps: SsoDeps): Promise<void> {
  try {
    const decoded = await requireOrgPrincipal(req, deps);
    const signInProvider = decoded.firebase?.sign_in_provider;
    const email = typeof decoded.email === 'string' ? decoded.email.trim() : '';
    res.setHeader('Cache-Control', 'no-store');
    if (!isSsoProviderId(signInProvider) || !email) {
      res.status(409).json({ outcome: 'not_set_up' });
      return;
    }
    // The token's address is the account's own, and the token's provider only says how this
    // session was opened. Neither proves that the company's provider stated this address:
    // a provider can be attached to an account that carries any address. So the account
    // itself is read, and the provider's own entry must carry the same address.
    const methods = await deps.identity.signInMethods(decoded.uid);
    const stated = methods.find((method) => method.providerId === signInProvider)?.email;
    if (!stated || stated.trim().toLowerCase() !== email.toLowerCase()) {
      console.warn('[sso] refused: the provider did not state the account address', { uid: decoded.uid });
      res.status(409).json({ outcome: 'not_set_up' });
      return;
    }
    const result = await deps.store.complete({
      uid: decoded.uid,
      email,
      displayName: typeof decoded.name === 'string' ? decoded.name : '',
      signInProvider,
      onlySignInMethod: methods.length === 1,
      at: deps.now().toISOString(),
    });
    if (result.outcome === 'joined' || result.outcome === 'member') {
      if (decoded.email_verified !== true) {
        try {
          await deps.identity.markEmailVerified(decoded.uid);
        } catch (err) {
          // The person is in; they can still confirm the address by email.
          console.warn('[sso] could not mark the address as confirmed', (err as { code?: unknown } | null)?.code || 'error');
        }
      }
      if (result.outcome === 'joined') console.info('[sso] member joined', { uid: decoded.uid });
      res.json({ outcome: result.outcome });
      return;
    }
    res.status(result.outcome === 'no_seat' ? 409 : 403).json({ outcome: result.outcome });
  } catch (err) {
    fail(res, err, 'Sign-in could not be completed. Try again.', 'complete');
  }
}
