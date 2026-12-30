import React, { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, ClipboardList, Loader2, Plus, Trash2 } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/card';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { SelectMenu } from './ui/SelectMenu';
import { PlanFeatureNotice } from './PlanFeatureNotice';
import { useAuth } from '../lib/AuthContext';
import {
  loadCustomQuestionnaires,
  saveCustomQuestionnaires,
  type CustomQuestionnairesView,
} from '../lib/customQuestionnairesClient';
import {
  CUSTOM_QUESTION_TOPICS,
  DEFAULT_CUSTOM_TOPIC,
  MAX_NAME_CHARS,
  MAX_OPTIONS,
  MAX_OPTION_CHARS,
  MAX_QUESTIONNAIRES,
  MAX_QUESTIONS_PER_QUESTIONNAIRE,
  MAX_QUESTION_CHARS,
  YES_NO_OPTIONS,
  cleanText,
} from '../lib/customQuestionnaires/questionnaires';
import type { QuestionType } from '../lib/vendor/types';

/**
 * Settings, "Your own questionnaires" (#528). An administrator writes the
 * workspace's own questions for vendors; a sender then adds a questionnaire to
 * an assessment on the "Custom" tab of "New assessment".
 *
 * The card is not shown where the deployment does not offer the feature.
 */

type QuestionRow = {
  key: string;
  id?: string;
  text: string;
  type: QuestionType;
  /** One answer choice per line, as typed. */
  optionsText: string;
  category: string;
};
type Row = { key: string; id?: string; name: string; questions: QuestionRow[] };

let seq = 0;
const nextKey = (prefix: string) => {
  seq += 1;
  return `${prefix}-${seq}`;
};

const rowsOf = (view: CustomQuestionnairesView): Row[] =>
  view.questionnaires.map((q) => ({
    key: `stored-${q.id}`,
    id: q.id,
    name: q.name,
    questions: q.questions.map((x) => ({
      key: `stored-${q.id}-${x.id}`,
      id: x.id,
      text: x.text,
      type: x.type,
      optionsText: x.options.join('\n'),
      category: x.category,
    })),
  }));

const optionsOf = (row: QuestionRow): string[] =>
  row.type === 'yesno' ? [] : row.optionsText.split('\n').map(cleanText).filter(Boolean);

const draftOf = (rows: Row[]) =>
  rows.map((row) => ({
    ...(row.id ? { id: row.id } : {}),
    name: row.name,
    questions: row.questions.map((q) => ({
      ...(q.id ? { id: q.id } : {}),
      text: q.text,
      type: q.type,
      options: optionsOf(q),
      category: q.category,
    })),
  }));

/** What would be stored, as one text, to tell whether anything was edited. */
const fingerprint = (rows: Row[]) =>
  JSON.stringify(
    rows.map((row) => [
      row.id || '',
      cleanText(row.name),
      row.questions.map((q) => [q.id || '', cleanText(q.text), q.type, optionsOf(q), q.category]),
    ]),
  );

const TYPE_OPTIONS = [
  { value: 'yesno', label: 'Yes / No / Partially / Not applicable' },
  { value: 'single_choice', label: 'One of your own answers' },
  { value: 'multiple_choice', label: 'Several of your own answers' },
];
const TOPIC_OPTIONS = CUSTOM_QUESTION_TOPICS.map((topic) => ({ value: topic, label: topic }));

const newQuestion = (): QuestionRow => ({
  key: nextKey('new-question'),
  text: '',
  type: 'yesno',
  optionsText: '',
  category: DEFAULT_CUSTOM_TOPIC,
});

const FIELD =
  'w-full rounded-md border border-white/10 bg-white/5 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-primary';

export function CustomQuestionnairesCard() {
  const { profile } = useAuth();
  const orgId = profile?.organizationId;
  const [view, setView] = useState<CustomQuestionnairesView | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    // A list read for another organization must never show for this one.
    setView(null);
    setRows([]);
    setOpen({});
    setMessage('');
    setError('');
    if (!orgId) return;
    let cancelled = false;
    loadCustomQuestionnaires()
      .then((next) => {
        if (cancelled) return;
        setView(next);
        setRows(rowsOf(next));
      })
      .catch(() => {
        // Not knowing is shown as nothing.
      });
    return () => {
      cancelled = true;
    };
  }, [orgId]);

  if (!view?.available) return null;
  if (view.plan && !view.plan.allowed) {
    // The workspace's plan does not include it: say which plan does, show no editor.
    return (
      <Card data-testid="custom-questionnaires-card" id="custom-questionnaires">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ClipboardList className="h-5 w-5 text-primary-text" aria-hidden="true" />
            Your own questionnaires
          </CardTitle>
          <CardDescription>Write your own questions for vendors and send them with an assessment.</CardDescription>
        </CardHeader>
        <CardContent>
          <PlanFeatureNotice decision={view.plan} />
        </CardContent>
      </Card>
    );
  }

  const canEdit = view.canEdit;
  const dirty = fingerprint(rows) !== fingerprint(rowsOf(view));

  const change = (next: (current: Row[]) => Row[]) => {
    setMessage('');
    setRows(next);
  };
  const editRow = (key: string, patch: Partial<Row>) =>
    change((current) => current.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  const editQuestion = (rowKey: string, questionKey: string, patch: Partial<QuestionRow>) =>
    change((current) =>
      current.map((row) =>
        row.key === rowKey
          ? { ...row, questions: row.questions.map((q) => (q.key === questionKey ? { ...q, ...patch } : q)) }
          : row,
      ),
    );
  const addQuestionnaire = () => {
    const key = nextKey('new');
    change((current) => [...current, { key, name: '', questions: [newQuestion()] }]);
    setOpen((current) => ({ ...current, [key]: true }));
  };

  const save = async () => {
    if (!canEdit || saving) return;
    setSaving(true);
    setMessage('');
    setError('');
    try {
      const next = await saveCustomQuestionnaires(draftOf(rows), view.version);
      setView(next);
      setRows(rowsOf(next));
      setMessage(
        !next.changed
          ? 'Nothing changed, so no new version was saved.'
          : next.questionnaires.length === 0
            ? 'Saved. Your workspace has no questionnaires of its own now.'
            : 'Saved. You can add a questionnaire to an assessment on the “Custom” tab of “New assessment”.',
      );
    } catch (err: any) {
      if (err?.status === 409 && err?.questionnaires) {
        // Someone else saved first: show theirs, keep nothing of ours half-applied.
        setView(err.questionnaires);
        setRows(rowsOf(err.questionnaires));
      }
      setError(
        err?.code === 'plan_feature_required' && err?.message
          ? err.message
          : err?.status === 403
          ? 'Only an admin of this organization can change the questionnaires.'
          : err?.status === 413
            ? 'That is too much text to save at once. Shorten some questions or remove a questionnaire.'
            : (err?.status === 400 || err?.status === 409) && err?.message
              ? err.message
              : 'Could not save your questionnaires. Check your connection and try again.',
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card data-testid="custom-questionnaires-card" id="custom-questionnaires">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ClipboardList className="h-5 w-5 text-primary-text" aria-hidden="true" />
          Your own questionnaires
        </CardTitle>
        <CardDescription>
          Write your own questions for vendors. When you send an assessment you can add a questionnaire to the
          Guardentra packs, or send it on its own. Vendors see the name you give it.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {view.version > 0 && view.updatedAt ? (
          <p className="text-xs text-slate-400" data-testid="custom-questionnaires-version">
            Last changed
            {view.updatedByName ? ` by ${view.updatedByName}` : ''} on {new Date(view.updatedAt).toLocaleDateString()}.
          </p>
        ) : null}

        {rows.length === 0 ? (
          <p className="text-sm text-slate-300" data-testid="custom-questionnaires-empty">
            {canEdit
              ? 'No questionnaires yet. Add your first one.'
              : 'Your workspace has no questionnaires of its own yet. An organization admin can write one here.'}
          </p>
        ) : (
          <ul className="space-y-3">
            {rows.map((row, index) => {
              const isOpen = open[row.key] === true;
              const title = cleanText(row.name) || `Questionnaire ${index + 1}`;
              return (
                <li
                  key={row.key}
                  className="rounded-xl border border-white/10 bg-black/20"
                  data-testid="custom-questionnaire"
                >
                  <div className="flex flex-wrap items-center gap-2 p-3">
                    <button
                      type="button"
                      className="flex min-h-10 min-w-0 flex-1 items-center gap-2 text-left"
                      aria-expanded={isOpen}
                      onClick={() => setOpen((current) => ({ ...current, [row.key]: !isOpen }))}
                    >
                      {isOpen ? (
                        <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
                      ) : (
                        <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
                      )}
                      <span className="min-w-0 break-words font-medium text-white [overflow-wrap:anywhere]">{title}</span>
                      <span className="shrink-0 text-xs text-slate-400">
                        {row.questions.length} {row.questions.length === 1 ? 'question' : 'questions'}
                      </span>
                    </button>
                    {canEdit ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="min-h-10 shrink-0"
                        aria-label={`Remove questionnaire ${title}`}
                        onClick={() => change((current) => current.filter((r) => r.key !== row.key))}
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </Button>
                    ) : null}
                  </div>

                  {isOpen ? (
                    <div className="space-y-3 border-t border-white/5 p-3">
                      {canEdit ? (
                        <label className="block text-xs font-medium text-slate-300">
                          Name
                          <Input
                            value={row.name}
                            maxLength={MAX_NAME_CHARS}
                            onChange={(e) => editRow(row.key, { name: e.target.value })}
                            placeholder="For example: Questions for cloud providers"
                            className="mt-1 border-white/10 bg-white/5 text-white"
                          />
                        </label>
                      ) : null}
                      <ol className="space-y-3">
                        {row.questions.map((q, qIndex) => (
                          <li key={q.key} className="rounded-lg border border-white/5 bg-white/[0.03] p-3">
                            {canEdit ? (
                              <div className="space-y-2">
                                <div className="flex items-start gap-2">
                                  <span className="mt-2 w-6 shrink-0 text-right text-sm text-slate-400" aria-hidden="true">
                                    {qIndex + 1}.
                                  </span>
                                  <textarea
                                    value={q.text}
                                    onChange={(e) => editQuestion(row.key, q.key, { text: e.target.value })}
                                    rows={2}
                                    maxLength={MAX_QUESTION_CHARS}
                                    aria-label={`Question ${qIndex + 1} of ${title}`}
                                    placeholder="For example: Do you tell us before you move our data to another country?"
                                    className={`min-h-11 ${FIELD}`}
                                  />
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    className="mt-0.5 min-h-10 shrink-0"
                                    aria-label={`Remove question ${qIndex + 1} of ${title}`}
                                    disabled={row.questions.length <= 1}
                                    onClick={() =>
                                      editRow(row.key, { questions: row.questions.filter((x) => x.key !== q.key) })
                                    }
                                  >
                                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                                  </Button>
                                </div>
                                <div className="grid gap-2 pl-8 sm:grid-cols-2">
                                  <div>
                                    <p className="mb-1 text-xs text-slate-400">How the vendor answers</p>
                                    <SelectMenu
                                      aria-label={`Answer type of question ${qIndex + 1} of ${title}`}
                                      value={q.type}
                                      options={TYPE_OPTIONS}
                                      onChange={(value) => editQuestion(row.key, q.key, { type: value as QuestionType })}
                                    />
                                  </div>
                                  <div>
                                    <p className="mb-1 text-xs text-slate-400">Topic in the vendor’s questionnaire</p>
                                    <SelectMenu
                                      aria-label={`Topic of question ${qIndex + 1} of ${title}`}
                                      value={q.category}
                                      options={TOPIC_OPTIONS}
                                      onChange={(value) => editQuestion(row.key, q.key, { category: value })}
                                    />
                                  </div>
                                </div>
                                {q.type !== 'yesno' ? (
                                  <label className="block pl-8 text-xs text-slate-400">
                                    Your answers, one per line (2 to {MAX_OPTIONS}, up to {MAX_OPTION_CHARS} characters each)
                                    <textarea
                                      value={q.optionsText}
                                      onChange={(e) => editQuestion(row.key, q.key, { optionsText: e.target.value })}
                                      rows={3}
                                      aria-label={`Answers of question ${qIndex + 1} of ${title}`}
                                      placeholder={'In the EU\nIn the US\nElsewhere'}
                                      className={`mt-1 ${FIELD}`}
                                    />
                                  </label>
                                ) : null}
                              </div>
                            ) : (
                              <div className="text-sm">
                                <p className="text-slate-200">
                                  <span className="mr-2 text-slate-400">{qIndex + 1}.</span>
                                  {q.text}
                                </p>
                                <p className="mt-1 text-xs text-slate-400">
                                  {q.category} · {(q.type === 'yesno' ? YES_NO_OPTIONS : optionsOf(q)).join(' / ')}
                                </p>
                              </div>
                            )}
                          </li>
                        ))}
                      </ol>
                      {canEdit ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="min-h-10"
                          disabled={row.questions.length >= MAX_QUESTIONS_PER_QUESTIONNAIRE}
                          onClick={() => editRow(row.key, { questions: [...row.questions, newQuestion()] })}
                        >
                          <Plus className="mr-2 h-4 w-4" aria-hidden="true" />
                          Add a question
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}

        {canEdit ? (
          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" variant="outline" onClick={addQuestionnaire} disabled={rows.length >= MAX_QUESTIONNAIRES}>
              <Plus className="mr-2 h-4 w-4" aria-hidden="true" />
              Add a questionnaire
            </Button>
            <Button type="button" onClick={() => void save()} disabled={!dirty || saving}>
              {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : null}
              Save questionnaires
            </Button>
            {rows.length >= MAX_QUESTIONNAIRES ? (
              <p className="text-xs text-slate-400">A workspace can have at most {MAX_QUESTIONNAIRES} questionnaires.</p>
            ) : null}
          </div>
        ) : (
          <p className="text-xs text-slate-400">Only organization admins can change the questionnaires.</p>
        )}
        {canEdit && view.questionnaires.length > 0 ? (
          <p className="text-xs text-slate-400">
            A change applies to assessments you send from now on. Assessments already sent keep the questions they
            were sent with.
          </p>
        ) : null}
        {canEdit ? (
          <p className="text-xs text-slate-400">
            For a yes or no question, word it so that “Yes” is the answer you hope for. A “No” then shows up as a gap
            in the review, like with the Guardentra packs.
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
