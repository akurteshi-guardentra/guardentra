import React, { useEffect, useState } from 'react';
import { ListChecks, Loader2, Plus, Trash2 } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';
import { Button } from './ui/button';
import { useAuth } from '../lib/AuthContext';
import { loadVendorStandard, saveVendorStandard, type VendorStandardView } from '../lib/vendorStandardClient';
import { MAX_REQUIREMENTS, MAX_REQUIREMENT_CHARS, cleanRequirementText } from '../lib/vendorStandard/standard';

/**
 * Settings, "Your vendor standard" (#436 B11). An administrator writes the
 * workspace's own requirements for vendors in plain words; reviewers then judge
 * each vendor against them on the assessment review screen.
 *
 * The card is not shown where the deployment does not offer the standard.
 */

type Row = { key: string; id?: string; text: string };

let rowSeq = 0;
const rowsOf = (standard: VendorStandardView): Row[] =>
  standard.requirements.map((r) => ({ key: `stored-${r.id}`, id: r.id, text: r.text }));

const EXAMPLES = [
  'All staff with access to our data use two-step sign-in.',
  'We are told about a security incident that affects our data within 72 hours.',
  'Our data is encrypted when stored and when sent.',
];

export function VendorStandardCard() {
  const { profile } = useAuth();
  const orgId = profile?.organizationId;
  const [standard, setStandard] = useState<VendorStandardView | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    // A standard read for another organization must never show for this one.
    setStandard(null);
    setRows([]);
    setMessage('');
    setError('');
    if (!orgId) return;
    let cancelled = false;
    loadVendorStandard()
      .then((next) => {
        if (cancelled) return;
        setStandard(next);
        setRows(rowsOf(next));
      })
      .catch(() => {
        // Not knowing is shown as nothing.
      });
    return () => {
      cancelled = true;
    };
  }, [orgId]);

  if (!standard?.available) return null;

  const canEdit = standard.canEdit;
  const stored = standard.requirements;
  const dirty =
    rows.length !== stored.length || rows.some((row, i) => row.id !== stored[i]?.id || cleanRequirementText(row.text) !== stored[i]?.text);

  const edit = (key: string, text: string) => {
    setMessage('');
    setRows((current) => current.map((row) => (row.key === key ? { ...row, text } : row)));
  };
  const add = (text = '') => {
    setMessage('');
    rowSeq += 1;
    setRows((current) => [...current, { key: `new-${rowSeq}`, text }]);
  };
  const remove = (key: string) => {
    setMessage('');
    setRows((current) => current.filter((row) => row.key !== key));
  };

  const save = async () => {
    if (!canEdit || saving) return;
    setSaving(true);
    setMessage('');
    setError('');
    try {
      const next = await saveVendorStandard(
        rows.map((row) => ({ ...(row.id ? { id: row.id } : {}), text: row.text })),
        standard.version,
      );
      setStandard(next);
      setRows(rowsOf(next));
      setMessage(
        !next.changed
          ? 'Nothing changed, so no new version was saved.'
          : next.requirements.length === 0
            ? 'Saved. Your workspace has no vendor standard now.'
            : `Saved as version ${next.version}. Reviewers see it when they review a vendor’s answers.`,
      );
    } catch (err: any) {
      if (err?.status === 409 && err?.standard) {
        // Someone else saved first: show theirs, keep nothing of ours half-applied.
        setStandard(err.standard);
        setRows(rowsOf(err.standard));
      }
      setError(
        err?.status === 403
          ? 'Only an admin of this organization can change the vendor standard.'
          : (err?.status === 400 || err?.status === 409) && err?.message
            ? err.message
            : 'Could not save the vendor standard. Check your connection and try again.',
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card data-testid="vendor-standard-card">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ListChecks className="h-5 w-5 text-primary-text" aria-hidden="true" />
          Your vendor standard
        </CardTitle>
        <CardDescription>
          Write what your company requires of its vendors, one requirement per line, in your own words. Reviewers
          then mark each requirement as met or not met when they review a vendor’s answers.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {standard.version > 0 ? (
          <p className="text-xs text-slate-400" data-testid="vendor-standard-version">
            Version {standard.version}
            {standard.updatedByName ? `, last changed by ${standard.updatedByName}` : ''}
            {standard.updatedAt ? ` on ${new Date(standard.updatedAt).toLocaleDateString()}` : ''}.
          </p>
        ) : null}
        {rows.length === 0 ? (
          <p className="text-sm text-slate-300" data-testid="vendor-standard-empty">
            {canEdit
              ? 'No requirements yet. Add your first one, or start from an example.'
              : 'Your workspace has no vendor standard yet. An organization admin can write one here.'}
          </p>
        ) : (
          <ol className="space-y-2">
            {rows.map((row, index) => (
              <li key={row.key} className="flex items-start gap-2">
                <span className="mt-2 w-6 shrink-0 text-right text-sm text-slate-400" aria-hidden="true">
                  {index + 1}.
                </span>
                {canEdit ? (
                  <>
                    <textarea
                      value={row.text}
                      onChange={(e) => edit(row.key, e.target.value)}
                      rows={2}
                      maxLength={MAX_REQUIREMENT_CHARS}
                      aria-label={`Requirement ${index + 1}`}
                      placeholder="For example: Our data is encrypted when stored and when sent."
                      className="min-h-11 w-full rounded-md border border-white/10 bg-white/5 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-primary"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="mt-0.5 min-h-10 shrink-0"
                      aria-label={`Remove requirement ${index + 1}`}
                      onClick={() => remove(row.key)}
                    >
                      <Trash2 className="h-4 w-4" aria-hidden="true" />
                    </Button>
                  </>
                ) : (
                  <p className="py-2 text-sm text-slate-200">{row.text}</p>
                )}
              </li>
            ))}
          </ol>
        )}
        {canEdit && rows.length === 0 ? (
          <div className="flex flex-wrap gap-2">
            {EXAMPLES.map((example) => (
              <Button key={example} type="button" variant="outline" size="sm" className="h-auto min-h-10 whitespace-normal text-left" onClick={() => add(example)}>
                <Plus className="mr-2 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                {example}
              </Button>
            ))}
          </div>
        ) : null}
        {canEdit ? (
          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" variant="outline" onClick={() => add()} disabled={rows.length >= MAX_REQUIREMENTS}>
              <Plus className="mr-2 h-4 w-4" aria-hidden="true" />
              Add a requirement
            </Button>
            <Button type="button" onClick={() => void save()} disabled={!dirty || saving}>
              {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : null}
              Save standard
            </Button>
            {rows.length >= MAX_REQUIREMENTS ? (
              <p className="text-xs text-slate-400">A standard can have at most {MAX_REQUIREMENTS} requirements.</p>
            ) : null}
          </div>
        ) : (
          <p className="text-xs text-slate-400">Only organization admins can change the vendor standard.</p>
        )}
        {canEdit && stored.length > 0 ? (
          <p className="text-xs text-slate-400">
            If you reword a requirement, verdicts already recorded for it on open assessments are asked for again.
            Assessments with a recorded decision keep the verdicts they have.
          </p>
        ) : null}
        {standard.aiAvailable ? (
          <p className="text-xs text-slate-400" data-testid="vendor-standard-ai-note">
            When a reviewer asks the AI for a first reading, your requirements are sent to our AI provider, Google,
            together with the vendor’s written answers. Do not put confidential details into a requirement.
          </p>
        ) : null}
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
