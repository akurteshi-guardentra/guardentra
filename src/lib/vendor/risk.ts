import type { RiskLevel, Vendor } from './types';

/** Dark-theme risk bands matching Guardentra UI. */
export function riskLevelFromScore(score: number): RiskLevel {
  if (score >= 85) return 'Critical';
  if (score >= 70) return 'High';
  if (score >= 50) return 'Medium';
  return 'Low';
}

export function riskBandClasses(level: RiskLevel): string {
  switch (level) {
    case 'Critical':
      return 'bg-rose-500/10 text-rose-400 border-rose-500/30';
    case 'High':
      return 'bg-orange-500/10 text-orange-400 border-orange-500/30';
    case 'Medium':
      return 'bg-amber-500/10 text-amber-400 border-amber-500/30';
    case 'Low':
      return 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30';
  }
}

export function effectiveRiskLevel(
  vendor: Pick<Vendor, 'criticality' | 'riskScore'> & {
    finalRating?: RiskLevel;
    impactLevel?: RiskLevel;
    residualRiskLevel?: RiskLevel;
  }
): RiskLevel {
  // Reviewer-recorded residual risk from the latest decision (label only, no numeric score).
  // It is written by the server with the decision and comes first: a rating that
  // staff can save from a browser must not replace the result of a review.
  if (vendor.residualRiskLevel) return vendor.residualRiskLevel;
  if (vendor.finalRating) return vendor.finalRating;
  if (vendor.riskScore > 0) return riskLevelFromScore(vendor.riskScore);
  if (vendor.impactLevel) return vendor.impactLevel;
  return vendor.criticality;
}

/** True when a reviewer decision or a stored score has assessed this vendor's risk. */
export function hasAssessedRiskLevel(
  vendor: Pick<Vendor, 'riskScore'> & { residualRiskLevel?: RiskLevel }
): boolean {
  return Boolean(vendor.residualRiskLevel) || vendor.riskScore > 0;
}

/** True when the vendor has a real, stored risk score rather than a derived/fabricated one. */
export function hasRealRiskScore(vendor: Pick<Vendor, 'riskScore'>): boolean {
  return vendor.riskScore > 0;
}

/** Display score: prefer stored riskScore; otherwise a band midpoint for mockup-style chips. */
export function displayRiskScore(
  vendor: Pick<Vendor, 'criticality' | 'riskScore'> & { finalRating?: RiskLevel; impactLevel?: RiskLevel }
): number {
  if (vendor.riskScore > 0) return Math.round(vendor.riskScore);
  switch (effectiveRiskLevel(vendor)) {
    case 'Critical':
      return 92;
    case 'High':
      return 78;
    case 'Medium':
      return 55;
    case 'Low':
      return 35;
  }
}

export function assessmentStatusClasses(status: string): string {
  const s = status.toLowerCase();
  if (s.includes('complete')) return 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20';
  if (s.includes('progress')) return 'bg-sky-500/10 text-sky-400 border-sky-500/20';
  if (s.includes('due') && !s.includes('over')) return 'bg-orange-500/10 text-orange-400 border-orange-500/20';
  if (s.includes('overdue')) return 'bg-rose-500/10 text-rose-400 border-rose-500/20';
  // Under review = the reviewer owns the next step; Sent = waiting on the vendor.
  // Distinct colours, and the status word is always shown next to them.
  if (s.includes('review')) return 'bg-indigo-500/10 text-indigo-300 border-indigo-400/30';
  if (s.includes('sent')) return 'bg-slate-500/10 text-slate-300 border-slate-400/30';
  return 'bg-white/5 text-slate-400 border-white/10';
}

/** Solid chart colour for a status, as a text class: the donut segment and its dot use currentColor. */
export function assessmentStatusChartClass(status: string): string {
  const s = status.toLowerCase();
  if (s.includes('complete')) return 'text-emerald-500';
  if (s.includes('progress')) return 'text-sky-500';
  if (s.includes('review')) return 'text-violet-500';
  if (s.includes('sent')) return 'text-slate-400';
  if (s.includes('not started')) return 'text-amber-600';
  return 'text-slate-500';
}

/** Bar fill for a risk level; the level is always written next to it. */
export function riskBarClass(level: RiskLevel): string {
  switch (level) {
    case 'Critical':
      return 'bg-rose-500';
    case 'High':
      return 'bg-orange-500';
    case 'Medium':
      return 'bg-amber-400';
    case 'Low':
      return 'bg-emerald-500';
  }
}
