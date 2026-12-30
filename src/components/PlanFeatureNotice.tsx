import React from 'react';
import { Link } from 'react-router-dom';
import { Lock } from 'lucide-react';
import type { PlanFeatureDecision } from '../lib/plans';

/**
 * What a workspace sees in place of a feature its plan does not include.
 * Use with usePlanFeature: `if (decision && !decision.allowed) return <PlanFeatureNotice decision={decision} />`.
 */
export function PlanFeatureNotice({ decision }: { decision: PlanFeatureDecision }) {
  return (
    <div
      className="flex items-start gap-3 rounded-xl border border-white/10 bg-white/[0.04] px-4 py-3 text-sm text-slate-300"
      data-testid="plan-feature-notice"
    >
      <Lock className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
      <p>
        {decision.label} is part of the {decision.requiredPlanName} plan.{' '}
        <Link to="/pricing" className="text-primary-text underline underline-offset-2 hover:text-white">
          See plans
        </Link>
      </p>
    </div>
  );
}
