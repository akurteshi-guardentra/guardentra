import React, { useEffect, useState } from 'react';
import { Loader2, Workflow } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';
import { Button } from './ui/button';
import { useAuth } from '../lib/AuthContext';
import { usePlanFeature } from '../lib/usePlanFeature';
import { PlanFeatureNotice } from './PlanFeatureNotice';
import { loadReviewWorkflow, saveReviewWorkflow, type ReviewWorkflowView } from '../lib/reviewWorkflowClient';
import {
  MAX_REVIEW_DAYS,
  describeWorkflow,
  sameWorkflow,
  type DeciderRule,
  type ReviewWorkflow,
  type SecondApprovalRule,
} from '../lib/reviewWorkflow/workflow';

/**
 * Settings, "Review workflow" (#530). An administrator chooses who records the
 * final decision on a vendor, when a second person must approve, and how long a
 * review may take. The server applies the rules; this card only edits them.
 *
 * The card is not shown where the deployment does not offer the workflow.
 */

const DECIDER_OPTIONS: Array<{ value: DeciderRule; label: string; hint: string }> = [
  { value: 'any_reviewer', label: 'Any reviewer', hint: 'Every member of the workspace can approve or reject a vendor.' },
  {
    value: 'admins_only',
    label: 'Administrators only',
    hint: 'Members review the answers and can send them back for corrections. An administrator approves or rejects.',
  },
];

const SECOND_OPTIONS: Array<{ value: SecondApprovalRule; label: string; hint: string }> = [
  { value: 'off', label: 'No second approval', hint: 'One person’s decision is final.' },
  {
    value: 'high_risk',
    label: 'For high-risk vendors',
    hint: 'When the vendor’s criticality or the residual risk is High or Critical, a second person must confirm the approval.',
  },
  { value: 'always', label: 'For every vendor', hint: 'A second person must confirm every approval.' },
];

function Choice<T extends string>({
  name,
  legend,
  options,
  value,
  disabled,
  onChange,
}: {
  name: string;
  legend: string;
  options: Array<{ value: T; label: string; hint: string }>;
  value: T;
  disabled: boolean;
  onChange: (value: T) => void;
}) {
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-semibold text-slate-100">{legend}</legend>
      {options.map((option) => (
        <label
          key={option.value}
          className="flex min-h-11 cursor-pointer items-start gap-3 rounded-md border border-white/10 bg-white/5 px-3 py-2 has-[:checked]:border-primary has-[:disabled]:cursor-default"
        >
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={value === option.value}
            disabled={disabled}
            onChange={() => onChange(option.value)}
            className="mt-1 h-4 w-4 shrink-0 accent-primary"
          />
          <span>
            <span className="block text-sm text-slate-100">{option.label}</span>
            <span className="block text-xs text-slate-400">{option.hint}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

export function ReviewWorkflowCard() {
  const { profile } = useAuth();
  const plan = usePlanFeature('customWorkflows');
  const orgId = profile?.organizationId;
  const [stored, setStored] = useState<ReviewWorkflowView | null>(null);
  const [draft, setDraft] = useState<ReviewWorkflow | null>(null);
  const [daysText, setDaysText] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const show = (next: ReviewWorkflowView) => {
    setStored(next);
    setDraft(next.workflow);
    setDaysText(next.workflow.reviewDays > 0 ? String(next.workflow.reviewDays) : '');
  };

  useEffect(() => {
    // A workflow read for another organization must never show for this one.
    setStored(null);
    setDraft(null);
    setMessage('');
    setError('');
    if (!orgId) return;
    let cancelled = false;
    loadReviewWorkflow()
      .then((next) => {
        if (!cancelled) show(next);
      })
      .catch(() => {
        // Not knowing is shown as nothing.
      });
    return () => {
      cancelled = true;
    };
  }, [orgId]);

  if (stored && !stored.available && stored.planRequired && plan.decision && !plan.decision.allowed) {
    return (
      <div data-testid="review-workflow-plan">
        <PlanFeatureNotice decision={plan.decision} />
      </div>
    );
  }
  if (!stored?.available || !draft) return null;

  const canEdit = stored.canEdit;
  const days = daysText.trim() === '' ? 0 : Number(daysText);
  const daysValid = Number.isInteger(days) && days >= 0 && days <= MAX_REVIEW_DAYS;
  const next: ReviewWorkflow = { ...draft, reviewDays: daysValid ? days : draft.reviewDays };
  const dirty = !daysValid || !sameWorkflow(next, stored.workflow);
  const change = (patch: Partial<ReviewWorkflow>) => {
    setMessage('');
    setError('');
    setDraft((current) => (current ? { ...current, ...patch } : current));
  };

  const save = async () => {
    if (!canEdit || saving || !daysValid) return;
    setSaving(true);
    setMessage('');
    setError('');
    try {
      const saved = await saveReviewWorkflow(next, stored.version);
      show(saved);
      setMessage(
        saved.changed
          ? 'Saved. The new rules apply to every decision from now on.'
          : 'Nothing changed, so nothing was saved.',
      );
    } catch (err: any) {
      if (err?.status === 409 && err?.workflow) show(err.workflow);
      setError(
        err?.code === 'plan_feature_required' && err?.message
          ? err.message
          : err?.status === 403
            ? 'Only an admin of this organization can change the review workflow.'
            : (err?.status === 400 || err?.status === 409) && err?.message
              ? err.message
              : 'Could not save the review workflow. Check your connection and try again.',
      );
    } finally {
      setSaving(false);
    }
  };

  const summary = describeWorkflow(stored.workflow);

  return (
    <Card data-testid="review-workflow-card">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Workflow className="h-5 w-5 text-primary-text" aria-hidden="true" />
          Review workflow
        </CardTitle>
        <CardDescription>
          Choose how your company decides on a vendor: who records the decision, when a second person must
          approve, and how long a review may take.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {stored.version > 0 ? (
          <p className="text-xs text-slate-400" data-testid="review-workflow-version">
            Version {stored.version}
            {stored.updatedByName ? `, last changed by ${stored.updatedByName}` : ''}
            {stored.updatedAt ? ` on ${new Date(stored.updatedAt).toLocaleDateString()}` : ''}.
          </p>
        ) : null}
        {canEdit ? (
          <>
            <Choice
              name="review-workflow-decider"
              legend="Who records the final decision"
              options={DECIDER_OPTIONS}
              value={draft.decider}
              disabled={saving}
              onChange={(decider) => change({ decider })}
            />
            <Choice
              name="review-workflow-second"
              legend="Second approval"
              options={SECOND_OPTIONS}
              value={draft.secondApproval}
              disabled={saving}
              onChange={(secondApproval) => change({ secondApproval })}
            />
            <div>
              <label htmlFor="review-workflow-days" className="block text-sm font-semibold text-slate-100">
                Review deadline
              </label>
              <p className="text-xs text-slate-400">
                Days your team has to decide after a vendor submits. Late reviews are marked in the assessment
                list. Leave empty for no deadline.
              </p>
              <div className="mt-2 flex items-center gap-2">
                <input
                  id="review-workflow-days"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={MAX_REVIEW_DAYS}
                  step={1}
                  value={daysText}
                  disabled={saving}
                  onChange={(e) => {
                    setMessage('');
                    setError('');
                    setDaysText(e.target.value);
                  }}
                  aria-invalid={!daysValid || undefined}
                  aria-describedby={!daysValid ? 'review-workflow-days-error' : undefined}
                  className="h-11 w-24 rounded-md border border-white/10 bg-white/5 px-3 text-sm text-slate-100 focus:outline-none focus:ring-2 focus:ring-primary"
                />
                <span className="text-sm text-slate-300">days</span>
              </div>
              {!daysValid ? (
                <p id="review-workflow-days-error" className="mt-1 text-xs text-rose-200">
                  Enter a whole number from 1 to {MAX_REVIEW_DAYS}, or leave it empty.
                </p>
              ) : null}
            </div>
            <Button type="button" onClick={() => void save()} disabled={!dirty || !daysValid || saving}>
              {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : null}
              Save workflow
            </Button>
          </>
        ) : (
          <>
            {summary.length === 0 ? (
              <p className="text-sm text-slate-300" data-testid="review-workflow-default">
                Any reviewer records the decision, with no second approval and no review deadline.
              </p>
            ) : (
              <ul className="list-disc space-y-1 pl-5 text-sm text-slate-200" data-testid="review-workflow-summary">
                {summary.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            )}
            <p className="text-xs text-slate-400">Only organization admins can change the review workflow.</p>
          </>
        )}
        {message ? (
          <p className="text-sm text-slate-300" role="status">
            {message}
          </p>
        ) : null}
        {error ? (
          <p className="text-sm text-rose-200" role="alert">
            {error}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
