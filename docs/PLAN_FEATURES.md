# Plans in the app: features per plan and partner pools

Price list: `src/lib/pricingPlans.ts`. Caps and the tables below: `src/lib/plans.ts`
and `server/lib/plans.ts` (kept identical; `src/tests/planFeatures.test.ts` compares them).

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
   if (loading) return null;
   if (decision && !decision.allowed) return <PlanFeatureNotice decision={decision} />;
   ```
4. On the price page, take "(planned)" off the feature in `src/lib/pricingPlans.ts`
   in the same pull request that makes it available.

Rules:

- A workspace's tier is decided exactly as its vendor limit is
  (`effectiveVendorEntitlement`): Free, or the plan on its organization document.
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
