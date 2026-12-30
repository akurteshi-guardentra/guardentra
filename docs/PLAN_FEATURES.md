# Plans in the app: features per plan and partner pools

Price list: `src/lib/pricingPlans.ts`. Caps and the tables below: `src/lib/plans.ts`
and `server/lib/plans.ts` (the feature and partner block is kept identical; `src/tests/planFeatures.test.ts` compares the tables and the decisions).

## Putting a feature behind a plan

1. Add or find its row in `PLAN_FEATURES` in **both** plan files:
   `myFeature: { minPlan: 'professional', enforced: true, label: 'My feature' }`.
   `minPlan` is the cheapest plan that includes it. Higher plans include it too.
2. **Server, on every route of the feature** (this is the real check):

   ```ts
   import { PlanFeatureError, requirePlanFeature } from '../lib/planFeatures.ts';

   try {
     await requirePlanFeature(db, organizationId, 'myFeature');
   } catch (err) {
     if (err instanceof PlanFeatureError) return res.status(err.status).json(err.body());
     throw err;
   }
   ```

   `organizationId` is the organization the request acts in, from the server's own
   check of the caller, never from the request body. A route that already holds the
   organization document can call `planFeatureForOrgSnapshot(orgSnap, 'myFeature')`.
   The refusal is `403` with `code: 'plan_feature_required'`, `feature` and `requiredPlan`.
3. **Browser, for what is shown** (display only):

   ```tsx
   const { loading, decision } = usePlanFeature('myFeature');
   if (loading || !decision) return null; // plan unknown: show nothing
   if (!decision.allowed) return <PlanFeatureNotice decision={decision} />;
   ```

   The hook reads the signed-in person's own company. Partner staff working in a
   client's workspace are decided by the server check for that client.
4. On the price page, "(planned)" comes off the feature in `src/lib/pricingPlans.ts`
   only in the pull request that switches the feature on for production. Staging and
   production run the same price page, so a feature that is on for staging only stays
   "(planned)".

Rules:

- A workspace's tier is decided as its vendor limit is (`effectiveVendorEntitlement`):
  Free, or the plan on its organization document. For a paid feature the plan counts
  only while `subscriptionStatus` is `active`, `trialing` or `past_due`. A plan given by
  contract, without Stripe, needs `subscriptionStatus: 'active'` set by an operator too.
  Growth ranks with Professional and Gov with Enterprise.
- `enforced: false` marks a feature every workspace has today (remediation tracking,
  reminders, roles). It stays open to all until the owner decides otherwise. Do not
  flip it to `true` without the owner's yes: Free and existing workspaces would lose it.
- A scheduled job (no request) checks the same way with `requirePlanFeature` per organization.
- Firestore rules do not know plans. A paid feature must do its writes through a
  server route; do not rely on a client-side check.

## Partner program plans

A partner's plan is the record `partner_plans/{partnerOrgId}`:
`{ planId: 'launch' | 'growth' | 'scale' | 'elite', status: 'active' }`.
No rule matches that collection, so only the server (Admin SDK) reads or writes it.
An operator sets it when the partner signs; there is no screen or checkout for it yet.

With an active record:

- **Client organizations:** confirming one more client than the plan includes is
  refused (`409 partner_client_limit`). Elite has no limit.
- **Pooled vendors:** when a connected client's own plan is full, it may still add
  vendors while the sum of all connected clients' vendors is below the pool. When the
  pool is full too, the usual limit message names the pool.
- The partner's admins see the use on the Settings "Partners" card.

With no record, nothing is counted and partners work as before. Ending a plan
(`status` other than `active`) removes nothing; clients above their own plan limit
simply cannot add more.

### Partner extras (co-branded and white-label reports, white-label platform, API)

These follow the partner's program plan, not an organization's direct plan:
`PARTNER_PLAN_FEATURES` in both plan files. No plan record means not included.

```ts
import { partnerPlanFeature, requirePartnerPlanFeature, PartnerPlanFeatureError } from '../lib/partner/partnerPlan.ts';

// Saving a setting: refuse (403 plan_feature_required, same shape as PlanFeatureError).
await requirePartnerPlanFeature(db, partnerOrgId, 'whiteLabelReports');
// Producing something: never an error, fall back when `allowed` is false.
const { allowed } = await partnerPlanFeature(db, partnerOrgId, 'whiteLabelReports');
```

## Proving a plan feature on staging

One shared set of made-up staging workspaces for every feature: an Enterprise
workspace, a partner on Launch, and the regression account left on Free for the
refusal. The owner's-PC scripts and run sheet are not in this repository: they are in
the Claude project's shared files under `ops/staging-paid-test-workspaces/` (staging
only; needs the owner's typed line).
A feature that needs a higher partner plan asks for that record to be changed there.
