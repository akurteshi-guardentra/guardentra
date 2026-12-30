import { questionnaireSizeNote } from '../lib/vendor/questionnaireSizeNote';
import { SelectMenu } from '../components/ui/SelectMenu';
import { safeOrgLogoPath } from '../lib/orgLogo';
import React, { useEffect, useMemo, useState, useRef } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { doc, getDoc } from 'firebase/firestore';
import { Check, ChevronDown, ChevronRight, Eye, ListChecks, Search } from 'lucide-react';
import { db } from '../firebase';
import { useAuth } from '../lib/AuthContext';
import { authHeaders } from '../lib/authHeaders';
import { Button } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { PageShell } from '../components/spine/PageShell';
import { cn } from '../lib/utils';
import { FRAMEWORK_CATALOG } from '../lib/vendor/constants';
import type { FrameworkId } from '../lib/vendor/types';
import {
  displayRiskScore,
  effectiveRiskLevel,
  hasAssessedRiskLevel,
  hasRealRiskScore,
  riskBandClasses,
} from '../lib/vendor/risk';
import { validateAssessmentWizard } from '../lib/vendor/validators';
import { SAFE_NO_QUESTIONS } from '../lib/vendor/safePackWording';
import {
  QUESTION_CATEGORIES,
  type PortalQuestion,
  TOPIC_FRAMEWORK_IDS,
} from '../lib/vendor/questionBank';
import {
  buildQuestionsForPackIds,
  resolvePackIdsForFrameworks,
  applyTierQuestionCap,
} from '../lib/vendor/frameworkPacks';
import { loadOrgFrameworkPackDefaults } from '../lib/vendor/orgFrameworkPacks';
import {
  US_BUYER_PACKS,
  buyerPackForFrameworks,
  buyerPackQuestionCount,
  getBuyerPack,
} from '../lib/vendor/buyerPacks';
import { useOrgVendors } from '../lib/vendor/useOrgVendors';
import {
  MAX_CUSTOM_QUESTIONS_PER_ASSESSMENT,
  buildCustomPortalQuestions,
  pickQuestionnaires,
} from '../lib/customQuestionnaires/questionnaires';
import { loadCustomQuestionnaires, type CustomQuestionnairesView } from '../lib/customQuestionnairesClient';
import { createLocalAssessment } from '../lib/vendor/localAssessmentStore';
import {
  HOSTED_ASSESSMENT_SAVE_FAILED,
  isFirestoreUnavailableError,
  mayCreateLocalAssessment,
  mayFallbackAssessmentCreateToLocal,
} from '../lib/vendor/localVendorStore';
import {
  syncVendorAfterAssessmentCreate,
} from '../lib/vendor/syncVendorAssessment';
import { buildCreateAssessmentFields } from '../lib/vendor/assessmentLifecycle';
import { isFeatureEnabled } from '../lib/featureFlags';
import { sendNotificationIntent } from '../lib/notifications';
import {
  DEFAULT_WIZARD_FRAMEWORKS,
  isTriageTier,
  parseFrameworksParam,
  startingFrameworksForVendor,
} from '../lib/vendor/fastTrackTriage';
import { loadVendorTriage } from '../lib/vendor/vendorTriageStore';
import { PlanFeatureNotice } from '../components/PlanFeatureNotice';
import { emitAuditBestEffort } from '../lib/auditClient';
import { DEFAULT_DUE_IN_DAYS, MAX_DUE_IN_DAYS, clampDueInDays } from '../lib/vendor/dueDate';
import {
  DEFAULT_REMINDER_SCHEDULE_ID,
  REMINDER_SCHEDULES,
  reminderScheduleById,
  type ReminderScheduleId,
} from '../lib/vendor/reminderSchedule';

export function AssessmentWizard() {
  const { user, profile } = useAuth();
  const orgId = profile?.organizationId;
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const presetVendorId = params.get('vendorId') || '';
  // ?pack=us_healthcare starts from a US buyer pack; an explicit ?frameworks= list wins.
  const presetBuyerPack = getBuyerPack(params.get('pack'));
  const explicitFrameworks = parseFrameworksParam(params.get('frameworks'));
  const presetFrameworks = explicitFrameworks.length
    ? explicitFrameworks
    : presetBuyerPack
      ? [...presetBuyerPack.frameworks]
      : [];
  const presetTier = params.get('tier');
  const [packDefaults, setPackDefaults] = useState<Partial<Record<FrameworkId, string>>>({});
  const [activeTier, setActiveTier] = useState<string | null>(
    isTriageTier(presetTier) ? presetTier : null
  );
  const [reviewCadence, setReviewCadence] = useState<string | null>(null);
  // What is typed, kept as text so the field can be emptied and retyped; the
  // number used everywhere is always within the allowed range.
  const [dueInDaysText, setDueInDaysText] = useState(String(DEFAULT_DUE_IN_DAYS));
  const dueInDays = clampDueInDays(dueInDaysText);
  const [reminderId, setReminderId] = useState<ReminderScheduleId>(DEFAULT_REMINDER_SCHEDULE_ID);
  // Answer reuse: off unless the sender ticks it, and the box only shows when the feature is on.
  const answerReuseOn = isFeatureEnabled('vendorAnswerReuse');
  const [allowAnswerReuse, setAllowAnswerReuse] = useState(false);
  const [sendBanner, setSendBanner] = useState<{ tone: 'ok' | 'warn'; text: string } | null>(null);
  const [requesterOrgName, setRequesterOrgName] = useState('');
  const [requesterLogoUrl, setRequesterLogoUrl] = useState('');
  const [createRequestId] = useState(() => crypto.randomUUID());

  useEffect(() => {
    if (!orgId) return;
    void loadOrgFrameworkPackDefaults(orgId).then(setPackDefaults);
  }, [orgId]);

  // The workspace's own questionnaires (#528). Null until read, and where they are not offered.
  const [customView, setCustomView] = useState<CustomQuestionnairesView | null>(null);
  const [customIds, setCustomIds] = useState<string[]>([]);
  useEffect(() => {
    setCustomView(null);
    setCustomIds([]);
    if (!orgId) return;
    let cancelled = false;
    loadCustomQuestionnaires()
      .then((next) => {
        if (!cancelled) setCustomView(next);
      })
      .catch(() => {
        // Not knowing is shown as "not available".
      });
    return () => {
      cancelled = true;
    };
  }, [orgId]);
  // Switched on here, but the workspace's plan does not include it (the server decides).
  const customPlanBlocked = customView?.available === true && customView.plan?.allowed === false;
  const customAvailable = customView?.available === true && !customPlanBlocked;
  const chosenCustom = useMemo(
    () => (customAvailable ? pickQuestionnaires(customView?.questionnaires || [], customIds).chosen : []),
    [customAvailable, customView, customIds],
  );
  const toggleCustom = (id: string) =>
    setCustomIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  useEffect(() => {
    if (!orgId) return;
    let cancelled = false;
    void getDoc(doc(db, 'organizations', orgId)).then((snap) => {
      if (cancelled || !snap.exists()) return;
      const data = snap.data() || {};
      if (typeof data.name === 'string') setRequesterOrgName(data.name);
      // Only a logo this site serves for this company (#359); the server decides again at create.
      setRequesterLogoUrl(safeOrgLogoPath(data.logoUrl, orgId) || '');
    });
    return () => {
      cancelled = true;
    };
  }, [orgId]);

  useEffect(() => {
    if (isTriageTier(presetTier)) setActiveTier(presetTier);
  }, [presetTier]);

  const { vendors, mode: vendorMode, loading: vendorsLoading } = useOrgVendors(orgId);

  const [step, setStep] = useState<1 | 2 | 3 | 4>(
    presetVendorId && presetFrameworks.length ? 2 : presetVendorId ? 2 : 1
  );
  const [search, setSearch] = useState('');
  const [vendorId, setVendorId] = useState(presetVendorId);
  const [frameworks, setFrameworks] = useState<FrameworkId[]>(
    presetFrameworks.length ? presetFrameworks : [...DEFAULT_WIZARD_FRAMEWORKS]
  );
  const frameworksTouched = useRef(false);
  const [frameworkTab, setFrameworkTab] = useState<'recommended' | 'all' | 'industry' | 'topics' | 'custom'>(
    'recommended'
  );
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  // True while the chosen vendor's stored triage is being read: the selection
  // may still change, so the step's "Preview questionnaire" waits for it.
  const [triageLoading, setTriageLoading] = useState(false);
  useEffect(() => {
    if (!orgId || !vendorId || vendorId.startsWith('local_')) return;
    let cancelled = false;
    setTriageLoading(true);
    const applyFrameworks = (stored: unknown) => {
      const next = startingFrameworksForVendor({
        presetCount: presetFrameworks.length,
        touched: frameworksTouched.current,
        stored,
      });
      if (next) setFrameworks(next);
    };
    void loadVendorTriage(vendorId, orgId)
      .then((triage) => {
        if (cancelled) return;
        if (triage) {
          if (!isTriageTier(presetTier)) setActiveTier(triage.tier);
          setReviewCadence(triage.reviewCadence);
        }
        applyFrameworks(triage?.frameworks);
      })
      .catch(() => {
        // No stored triage to read (a vendor that was never triaged).
        if (!cancelled) applyFrameworks(null);
      })
      .finally(() => {
        if (!cancelled) setTriageLoading(false);
      });
    return () => {
      cancelled = true;
      setTriageLoading(false);
    };
  }, [orgId, vendorId, presetTier, presetFrameworks.length]);

  const frameworkPackIds = useMemo(
    () => resolvePackIdsForFrameworks(frameworks, packDefaults),
    [frameworks, packDefaults]
  );

  const uncappedQuestions = useMemo(
    () => (frameworkPackIds.length ? buildQuestionsForPackIds(frameworkPackIds) : []),
    [frameworkPackIds]
  );

  const packQuestions = useMemo(
    () => applyTierQuestionCap(uncappedQuestions, activeTier),
    [uncappedQuestions, activeTier]
  );
  // The sender's own questions follow the pack questions; the size limit never drops them.
  const customQuestions = useMemo(
    () => buildCustomPortalQuestions(chosenCustom, packQuestions),
    [chosenCustom, packQuestions]
  );
  const previewQuestions = useMemo(
    () => [...packQuestions, ...customQuestions],
    [packQuestions, customQuestions]
  );
  // What is stored and sent: "custom" stands for the workspace's own questionnaires.
  const sentFrameworks = useMemo<FrameworkId[]>(
    () => (chosenCustom.length ? [...frameworks.filter((id) => id !== 'custom'), 'custom'] : frameworks),
    [frameworks, chosenCustom]
  );
  const selectionNames = [
    ...frameworks
      .filter((id) => id !== 'custom')
      .map((id) => FRAMEWORK_CATALOG.find((f) => f.id === id)?.name || id),
    ...chosenCustom.map((q) => q.name),
  ].join(', ');

  const selected = vendors.find((v) => v.id === vendorId);

  const filtered = useMemo(() => {
    const s = search.toLowerCase();
    return vendors.filter((v) => !s || v.name.toLowerCase().includes(s));
  }, [vendors, search]);

  const catalogByTab = useMemo(() => {
    const recommendedIds: FrameworkId[] = ['nist_csf_2', 'soc2', 'iso27001'];
    const industryIds: FrameworkId[] = ['hipaa', 'pci_dss_4', 'cis_controls'];
    if (frameworkTab === 'recommended') {
      return FRAMEWORK_CATALOG.filter((f) => recommendedIds.includes(f.id));
    }
    if (frameworkTab === 'industry') {
      return FRAMEWORK_CATALOG.filter((f) => industryIds.includes(f.id));
    }
    if (frameworkTab === 'topics') {
      return FRAMEWORK_CATALOG.filter((f) => TOPIC_FRAMEWORK_IDS.includes(f.id));
    }
    if (frameworkTab === 'custom') {
      return FRAMEWORK_CATALOG.filter((f) => f.id === 'custom');
    }
    return FRAMEWORK_CATALOG.filter((f) => f.id !== 'custom');
  }, [frameworkTab]);

  const questionsByCategory = useMemo(() => {
    const map = Object.fromEntries(QUESTION_CATEGORIES.map((c) => [c, [] as PortalQuestion[]])) as Record<
      string,
      PortalQuestion[]
    >;
    for (const q of previewQuestions) {
      map[q.category] = map[q.category] || [];
      map[q.category].push(q);
    }
    return map;
  }, [previewQuestions]);

  const sourceQuestions =
    frameworks.reduce((sum, id) => {
      const f = FRAMEWORK_CATALOG.find((x) => x.id === id);
      return sum + (f?.questionCount || 0);
    }, 0) + chosenCustom.reduce((sum, q) => sum + q.questions.length, 0);
  const uniqueQuestions = previewQuestions.length;
  const sizeNote = questionnaireSizeNote({
    packCounts: [
      ...frameworkPackIds.map((id) => buildQuestionsForPackIds([id]).length),
      ...chosenCustom.map((q) => q.questions.length),
    ],
    merged: uncappedQuestions.length + customQuestions.length,
    final: uniqueQuestions,
    tier: activeTier,
  });

  const toggleFramework = (id: FrameworkId) => {
    if (id === 'custom') return;
    frameworksTouched.current = true;
    setFrameworks((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const continueToPreview = () => {
    const err = validateAssessmentWizard({ vendorId, frameworks, customQuestionnaires: chosenCustom.length });
    if (err) {
      setError(err);
      return;
    }
    if (!previewQuestions.length) {
      setError(SAFE_NO_QUESTIONS);
      return;
    }
    if (customQuestions.length > MAX_CUSTOM_QUESTIONS_PER_ASSESSMENT) {
      setError(
        `One assessment can carry at most ${MAX_CUSTOM_QUESTIONS_PER_ASSESSMENT} of your own questions. Choose fewer questionnaires.`
      );
      return;
    }
    setError('');
    const open: Record<string, boolean> = {};
    QUESTION_CATEGORIES.forEach((c) => {
      open[c] = true;
    });
    setExpanded(open);
    setStep(3);
  };

  const createLocalAndOpen = async () => {
    if (!mayCreateLocalAssessment(vendorMode, vendorId)) {
      setError(HOSTED_ASSESSMENT_SAVE_FAILED);
      return;
    }
    if (!orgId || !selected) return;
    if (!previewQuestions.length) {
      setError(SAFE_NO_QUESTIONS);
      return;
    }
    const due = new Date();
    due.setDate(due.getDate() + dueInDays);
    const schedule = reminderScheduleById(reminderId);
    const frameworkName = selectionNames;
    const fields = buildCreateAssessmentFields({
      vendorId,
      vendorName: selected.name,
      organizationId: orgId,
      frameworks: sentFrameworks,
      frameworkPackIds,
      frameworkName,
      questions: previewQuestions,
      sourceQuestionCount: sourceQuestions,
      dueAt: due.toISOString(),
      triageTier: activeTier,
      reviewCadence,
      reminderScheduleId: schedule.id,
      reminderSchedule: {
        daysBeforeDue: schedule.daysBeforeDue,
        onDue: schedule.onDue,
        daysAfterDue: schedule.daysAfterDue,
        label: schedule.label,
      },
      allowAnswerReuse: answerReuseOn && allowAnswerReuse,
      inviteEmail: selected.primaryContactEmail || null,
      requesterOrgName: requesterOrgName || null,
      requesterLogoUrl: requesterLogoUrl || null,
    });
    const local = createLocalAssessment(orgId, {
      vendorId: fields.vendorId,
      vendorName: fields.vendorName,
      frameworks: fields.frameworks,
      frameworkPackIds: fields.frameworkPackIds,
      questionBankVersion: fields.questionBankVersion,
      frameworkName: fields.frameworkName,
      status: fields.status,
      dueAt: fields.dueAt,
      questionCount: fields.questionCount,
      sourceQuestionCount: fields.sourceQuestionCount,
      questions: fields.questions,
      requesterOrgName: fields.requesterOrgName,
      requesterLogoUrl: fields.requesterLogoUrl,
    });
    await syncVendorAfterAssessmentCreate(orgId, vendorId, true);
    void emitAuditBestEffort({
      tenantId: orgId,
      eventType: 'assessment.created',
      actorId: user?.uid || null,
      objectType: 'assessment',
      objectId: local.id,
      payload: {
        vendorId,
        frameworks: sentFrameworks,
        triageTier: activeTier,
        questionCount: fields.questionCount,
        local: true,
      },
    });
    navigate(`/assessments?vendorId=${encodeURIComponent(vendorId)}`);
    return local.id;
  };

  const createAssessment = async () => {
    const err = validateAssessmentWizard({ vendorId, frameworks, customQuestionnaires: chosenCustom.length });
    if (err) {
      setError(err);
      return;
    }
    if (!previewQuestions.length) {
      setError(SAFE_NO_QUESTIONS);
      return;
    }
    if (!orgId || !selected) return;
    setSaving(true);
    setError('');
    setSendBanner(null);
    try {
      const due = new Date();
      due.setDate(due.getDate() + dueInDays);
      const schedule = reminderScheduleById(reminderId);
      const frameworkName = selectionNames;

      if (mayCreateLocalAssessment(vendorMode, vendorId)) {
        await createLocalAndOpen();
        return;
      }
      if (vendorMode === 'local' || vendorId.startsWith('local_') || vendorMode === 'unavailable') {
        setError(HOSTED_ASSESSMENT_SAVE_FAILED);
        return;
      }

      const writeTimeout = new Promise<never>((_, reject) => {
        window.setTimeout(() => {
          const e = new Error('Cloud assessment create timed out');
          (e as { code?: string }).code = 'unavailable';
          reject(e);
        }, 4000);
      });

      const fields = buildCreateAssessmentFields({
        vendorId,
        vendorName: selected.name,
        organizationId: orgId,
        frameworks: sentFrameworks,
        frameworkPackIds,
        frameworkName,
        questions: previewQuestions,
        sourceQuestionCount: sourceQuestions,
        dueAt: due.toISOString(),
        triageTier: activeTier,
        reviewCadence,
        reminderScheduleId: schedule.id,
        reminderSchedule: {
          daysBeforeDue: schedule.daysBeforeDue,
          onDue: schedule.onDue,
          daysAfterDue: schedule.daysAfterDue,
          label: schedule.label,
        },
        allowAnswerReuse: answerReuseOn && allowAnswerReuse,
        inviteEmail: selected.primaryContactEmail || null,
        requesterOrgName: requesterOrgName || null,
        requesterLogoUrl: requesterLogoUrl || null,
      });

      const createResponse = await Promise.race([
        fetch('/api/org/assessment-create', {
          method: 'POST',
          headers: await authHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({
            requestId: createRequestId,
            vendorId,
            frameworks: sentFrameworks,
            ...(chosenCustom.length
              ? {
                  customQuestionnaireIds: chosenCustom.map((q) => q.id),
                  customQuestionnairesVersion: customView?.version,
                }
              : {}),
            dueAt: fields.dueAt,
            triageTier: activeTier,
            reviewCadence,
            reminderScheduleId: schedule.id,
            reminderSchedule: {
              daysBeforeDue: schedule.daysBeforeDue,
              onDue: schedule.onDue,
              daysAfterDue: schedule.daysAfterDue,
              label: schedule.label,
            },
            ...(answerReuseOn && allowAnswerReuse ? { allowAnswerReuse: true } : {}),
          }),
        }),
        writeTimeout,
      ]);
      if (!createResponse.ok) {
        const body = (await createResponse.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || 'Cloud assessment create failed');
      }
      const created = (await createResponse.json()) as { assessmentId?: string };
      const assessmentId = String(created.assessmentId || '').trim();
      if (!assessmentId) throw new Error('Cloud assessment create returned no assessment id');

      const to = (selected.primaryContactEmail || '').trim();
      // What the list says after the jump: this page's own banner is gone by then.
      let inviteResult: 'sent' | 'failed' | 'none' = 'none';
      if (to) {
        try {
          await sendNotificationIntent({
            intentType: 'assessment_invite',
            objectId: assessmentId,
          });
          inviteResult = 'sent';
          setSendBanner({
            tone: 'ok',
            text: `Assessment created. The invitation to ${to} is queued. Guardentra cannot see whether an email arrives.`,
          });
        } catch (mailEx: unknown) {
          inviteResult = 'failed';
          setSendBanner({
            tone: 'warn',
            text: `Assessment created but not marked Sent: the invitation could not be sent${mailEx instanceof Error ? ` (${mailEx.message})` : ''}.`,
          });
        }
      } else {
        setSendBanner({
          tone: 'warn',
          text: 'Assessment created as Not Started. Add a primary contact email before sending an invite.',
        });
      }

      navigate(
        `/assessments?vendorId=${encodeURIComponent(vendorId)}&created=${encodeURIComponent(assessmentId)}&invite=${inviteResult}`
      );
    } catch (ex: unknown) {
      if (mayFallbackAssessmentCreateToLocal(ex)) {
        try {
          await createLocalAndOpen();
          return;
        } catch (localEx: unknown) {
          setError(localEx instanceof Error ? localEx.message : 'Failed to create local assessment.');
        }
      } else if (isFirestoreUnavailableError(ex) || vendorMode === 'unavailable') {
        setError(HOSTED_ASSESSMENT_SAVE_FAILED);
      } else {
        setError(ex instanceof Error ? ex.message : 'Failed to create assessment.');
      }
    } finally {
      setSaving(false);
    }
  };

  const setAllExpanded = (value: boolean) => {
    const next: Record<string, boolean> = {};
    QUESTION_CATEGORIES.forEach((c) => {
      next[c] = value;
    });
    setExpanded(next);
  };

  return (
    <PageShell
      eyebrow="Step 3 of 6 · Build & send"
      title="New assessment"
      showFastTrack
      fastTrackStage="wizard"
      fastTrackVendorId={vendorId || undefined}
      description={
        <>
          Pick frameworks, preview the questionnaire, then send with a due date and reminders.
          {vendorMode === 'local' ? (
            <span className="ml-2 inline-flex rounded-full border border-amber-500/30 px-2 py-0.5 text-xs font-bold uppercase tracking-wide text-amber-300">
              Local vendors
            </span>
          ) : vendorMode === 'unavailable' ? (
            <span className="ml-2 inline-flex rounded-full border border-rose-500/30 px-2 py-0.5 text-xs font-bold uppercase tracking-wide text-rose-300">
              Cloud vendors unavailable
            </span>
          ) : null}
        </>
      }
      actions={
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span
            className={cn(
              'rounded-full px-3 py-1 text-xs font-bold uppercase tracking-widest',
              step < 3 ? 'bg-primary text-white' : 'bg-white/10 text-slate-300'
            )}
          >
            1. Scope
          </span>
          <span
            className={cn(
              'rounded-full px-3 py-1 text-xs font-bold uppercase tracking-widest',
              step === 3 ? 'bg-primary text-white' : 'bg-white/10 text-slate-300'
            )}
          >
            2. Preview &amp; send
          </span>
        </div>
      }
    >
      {error && <p className="text-sm text-rose-400">{error}</p>}

      {step < 3 && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,17rem)_minmax(0,1fr)]">
            {/* Left: vendors */}
            <aside className="flex min-w-0 flex-col rounded-xl border border-white/5 bg-slate-900/50">
              <div className="border-b border-white/5 p-4">
                <h2 className="text-sm font-semibold text-white">Vendor</h2>
                <div className="relative mt-3">
                  <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <Input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search vendors..."
                    className="border-white/10 bg-black/20 pl-9 text-white"
                  />
                </div>
              </div>
              <div className="max-h-[28rem] space-y-1 overflow-y-auto p-2">
                {vendorsLoading && <p className="px-2 py-3 text-sm text-slate-400">Loading vendors…</p>}
                {!vendorsLoading &&
                  filtered.map((v) => {
                    const active = v.id === vendorId;
                    return (
                      <button
                        key={v.id}
                        type="button"
                        onClick={() => setVendorId(v.id)}
                        className={cn(
                          'flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left text-sm',
                          active ? 'bg-primary/20 text-white' : 'text-slate-300 hover:bg-white/5'
                        )}
                      >
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-white/10 text-xs font-semibold">
                          {v.name.slice(0, 2).toUpperCase()}
                        </span>
                        <span className="min-w-0 flex-1 truncate font-medium">{v.name}</span>
                        {active && <Check className="h-4 w-4 shrink-0 text-primary-text" />}
                      </button>
                    );
                  })}
                {!vendorsLoading && filtered.length === 0 && (
                  <div className="space-y-2 px-2 py-3 text-sm text-slate-400">
                    <p>No vendors found.</p>
                    <Link to="/vendors" className="text-primary-text hover:underline">
                      Add a vendor first →
                    </Link>
                  </div>
                )}
              </div>
            </aside>

            {/* Right: frameworks + selected card */}
            <div className="min-w-0 space-y-4">
              {selected ? (
                <div className="rounded-xl border border-primary/30 bg-primary/10 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-xs font-bold uppercase tracking-widest text-primary-text">Selected vendor</p>
                      <h2 className="mt-1 break-words text-lg font-semibold text-white">{selected.name}</h2>
                      <p className="text-sm text-slate-400">{selected.category || 'Uncategorized'}</p>
                      {activeTier && (
                        <p className="mt-2 text-xs text-emerald-300/90">
                          Recommended <span className="font-semibold">{activeTier}</span> scope
                          (max {activeTier === 'Lite' ? 20 : activeTier === 'Standard' ? 50 : 100}{' '}
                          unique questions, plus any add-on topics you pick)
                          {' · '}
                          <Link to={`/assessments/triage?vendorId=${encodeURIComponent(vendorId)}`} className="underline">
                            Retake triage
                          </Link>
                        </p>
                      )}
                      <p className="mt-2 break-words text-sm text-slate-300 [overflow-wrap:anywhere]">
                        {selected.primaryContactName || 'No contact name'}
                        {selected.primaryContactEmail ? (
                          <span className="text-slate-400"> · {selected.primaryContactEmail}</span>
                        ) : null}
                      </p>
                    </div>
                    <span
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium',
                        riskBandClasses(effectiveRiskLevel(selected))
                      )}
                    >
                      {hasRealRiskScore(selected) && (
                        <>
                          <span className="tabular-nums">{displayRiskScore(selected)}</span>
                          <span className="opacity-80">·</span>
                        </>
                      )}
                      {hasAssessedRiskLevel(selected) ? effectiveRiskLevel(selected) : 'Not assessed'}
                    </span>
                  </div>
                </div>
              ) : (
                <div className="rounded-xl border border-dashed border-white/15 bg-slate-900/40 p-4 text-sm text-slate-400">
                  Select a vendor from the list to build their assessment.
                  {presetVendorId && !selected && (
                    <span className="mt-1 block text-amber-300">
                      Preset vendor not in this org list — pick another vendor.
                    </span>
                  )}
                </div>
              )}

              <div className="rounded-xl border border-white/5 bg-slate-900/50 p-4">
                <div className="flex flex-wrap items-end justify-between gap-3">
                  <div>
                    <h2 className="text-lg font-semibold text-white">Build the right assessment</h2>
                    <p className="text-sm text-slate-400">
                      Select assessment packs. Guardentra removes duplicate questions automatically.
                    </p>
                  </div>
                </div>

                <div
                  className="mt-4"
                  role="group"
                  aria-labelledby="us-buyer-packs-label"
                  data-testid="us-buyer-packs"
                >
                  <p
                    id="us-buyer-packs-label"
                    className="text-xs font-semibold uppercase tracking-wide text-slate-400"
                  >
                    US buyer packs
                  </p>
                  <div className="mt-2 grid gap-2 sm:grid-cols-3">
                    {US_BUYER_PACKS.map((pack) => {
                      const active = buyerPackForFrameworks(frameworks)?.id === pack.id;
                      return (
                        <button
                          key={pack.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => {
                            frameworksTouched.current = true;
                            setFrameworks([...pack.frameworks]);
                          }}
                          className={cn(
                            'rounded-xl border p-3 text-left',
                            active
                              ? 'border-primary bg-primary/15'
                              : 'border-white/10 bg-black/20 hover:bg-white/5'
                          )}
                        >
                          <p className="flex items-center justify-between gap-2 font-medium text-white">
                            {pack.name}
                            {active ? <Check className="h-4 w-4 shrink-0" aria-hidden /> : null}
                          </p>
                          <p className="mt-1 text-xs text-slate-400">{pack.description}</p>
                          <p className="mt-2 text-xs text-primary-text">
                            Up to {buyerPackQuestionCount(pack, packDefaults)} unique questions
                          </p>
                        </button>
                      );
                    })}
                  </div>
                  <p className="mt-2 text-xs text-slate-400">
                    A buyer pack selects Guardentra-authored assessment packs for you. You can
                    still add or remove packs below.
                  </p>
                </div>

                <div className="mt-4 flex flex-wrap gap-1 border-b border-white/5 pb-px">
                  {(
                    [
                      ['recommended', 'Recommended'],
                      ['all', 'All'],
                      ['industry', 'Industry'],
                      ['topics', 'Add-on topics'],
                      ['custom', 'Custom'],
                    ] as const
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setFrameworkTab(id)}
                      className={cn(
                        '-mb-px border-b-2 px-3 py-2 text-sm font-medium transition-colors',
                        frameworkTab === id
                          ? 'border-primary text-white'
                          : 'border-transparent text-slate-400 hover:text-slate-200'
                      )}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {frameworkTab === 'topics' && (
                  <p className="mt-3 rounded-lg border border-white/10 bg-black/20 px-3 py-2 text-xs text-slate-300">
                    Short question sets on newer risks. Add one to any assessment, or send it on its
                    own. The vendor always gets every question of a topic you pick.
                  </p>
                )}

                {frameworkTab === 'custom' && customAvailable && (
                  <div className="mt-3 space-y-3" data-testid="wizard-custom-questionnaires">
                    <p className="rounded-lg border border-white/10 bg-black/20 px-3 py-2 text-xs text-slate-300">
                      Your workspace’s own questionnaires. Add one to the packs you picked, or clear the packs
                      and send it on its own. The vendor always gets every question of a questionnaire you pick.
                    </p>
                    {(customView?.questionnaires || []).length === 0 ? (
                      <p className="text-sm text-slate-300">
                        Your workspace has no questionnaires of its own yet.{' '}
                        {customView?.canEdit ? (
                          <Link to="/settings#custom-questionnaires" className="text-primary-text underline">
                            Write one in Settings
                          </Link>
                        ) : (
                          'An organization admin can write one in Settings.'
                        )}
                      </p>
                    ) : (
                      <div className="grid gap-3 sm:grid-cols-2">
                        {(customView?.questionnaires || []).map((q) => {
                          const on = customIds.includes(q.id);
                          return (
                            <button
                              key={q.id}
                              type="button"
                              aria-pressed={on}
                              onClick={() => toggleCustom(q.id)}
                              className={cn(
                                'rounded-xl border p-4 text-left',
                                on ? 'border-primary bg-primary/15' : 'border-white/10 bg-black/20 hover:bg-white/5'
                              )}
                            >
                              <div className="flex items-start justify-between gap-2">
                                <p className="min-w-0 break-words font-medium text-white [overflow-wrap:anywhere]">{q.name}</p>
                                <span
                                  className={cn(
                                    'mt-0.5 h-4 w-4 shrink-0 rounded border',
                                    on ? 'border-primary bg-primary' : 'border-white/20'
                                  )}
                                />
                              </div>
                              <p className="mt-1 text-sm text-slate-400">Written by your workspace</p>
                              <p className="mt-2 text-xs text-primary-text">
                                {q.questions.length} {q.questions.length === 1 ? 'question' : 'questions'}
                              </p>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {frameworkTab === 'custom' && customPlanBlocked && customView?.plan && (
                  <div className="mt-3" data-testid="wizard-custom-plan-notice">
                    <PlanFeatureNotice decision={customView.plan} />
                  </div>
                )}

                {frameworkTab === 'custom' && !customAvailable && !customPlanBlocked && (
                  <p className="mt-3 rounded-lg border border-amber-500/20 bg-amber-500/10 px-3 py-2 text-xs text-amber-100/90">
                    Custom questionnaires are not available yet. Use Recommended / Industry frameworks —
                    selecting Custom alone is blocked because it produces an empty questionnaire.
                  </p>
                )}

                <div className={cn('mt-4 grid gap-3 sm:grid-cols-2', frameworkTab === 'custom' && (customAvailable || customPlanBlocked) && 'hidden')}>
                  {catalogByTab.map((f) => {
                    const on = frameworks.includes(f.id);
                    const disabled = f.id === 'custom';
                    return (
                      <button
                        key={f.id}
                        type="button"
                        disabled={disabled}
                        aria-pressed={on && !disabled}
                        data-testid="wizard-pack"
                        onClick={() => {
                          if (disabled) return;
                          toggleFramework(f.id);
                        }}
                        className={cn(
                          'rounded-xl border p-4 text-left',
                          disabled && 'cursor-not-allowed opacity-50',
                          !disabled && on && 'border-primary bg-primary/15',
                          !disabled && !on && 'border-white/10 bg-black/20 hover:bg-white/5'
                        )}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <p className="font-medium text-white">{f.name}</p>
                          <span
                            className={cn(
                              'mt-0.5 h-4 w-4 shrink-0 rounded border',
                              on && !disabled ? 'border-primary bg-primary' : 'border-white/20'
                            )}
                          />
                        </div>
                        <p className="mt-1 text-sm text-slate-400">{f.description}</p>
                        <p className="mt-2 text-xs text-primary-text">
                          {f.questionCount ? `${f.questionCount} questions` : 'Coming later'}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-sky-500/20 bg-sky-500/10 px-4 py-3">
            <div className="flex items-start gap-3">
              <ListChecks className="mt-0.5 h-5 w-5 shrink-0 text-sky-300" />
              <div className="text-sm">
                <p className="font-medium text-sky-100">{sizeNote.title}</p>
                <p className="text-slate-400">{sizeNote.text}</p>
              </div>
            </div>
            <Button
              className="bg-primary text-white hover:bg-primary/90"
              onClick={continueToPreview}
              disabled={triageLoading}
            >
              <Eye className="mr-2 h-4 w-4" />
              Preview questionnaire
            </Button>
          </div>
        </div>
      )}

      {step === 3 && (
        <div className="space-y-6">
          {selected && (
            <div className="rounded-xl border border-primary/30 bg-primary/10 p-4 text-sm text-slate-200">
              <span className="font-medium">{selected.name}</span>
              <span className="text-slate-400">
                {' '}
                · {selectionNames}
              </span>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold text-white">Security assessment preview</h2>
              <p className="text-sm text-slate-400">
                {uniqueQuestions} questions across {QUESTION_CATEGORIES.length} categories — review before send.
              </p>
            </div>
            <div className="flex gap-2">
              <Button type="button" variant="outline" className="border-white/10" onClick={() => setAllExpanded(true)}>
                Expand all
              </Button>
              <Button type="button" variant="outline" className="border-white/10" onClick={() => setAllExpanded(false)}>
                Collapse all
              </Button>
            </div>
          </div>

          <div className="space-y-3">
            {QUESTION_CATEGORIES.map((category) => {
              const questions = questionsByCategory[category] || [];
              if (!questions.length) return null;
              const open = expanded[category] !== false;
              return (
                <div key={category} className="overflow-hidden rounded-xl border border-white/10 bg-slate-900/50">
                  <button
                    type="button"
                    className="flex w-full items-center justify-between px-4 py-3 text-left hover:bg-white/5"
                    onClick={() => setExpanded((prev) => ({ ...prev, [category]: !open }))}
                  >
                    <div className="flex items-center gap-2">
                      {open ? (
                        <ChevronDown className="h-4 w-4 text-slate-400" />
                      ) : (
                        <ChevronRight className="h-4 w-4 text-slate-400" />
                      )}
                      <span className="font-medium text-white">{category}</span>
                    </div>
                    <span className="text-xs text-slate-400">{questions.length} questions</span>
                  </button>
                  {open && (
                    <ol className="space-y-3 border-t border-white/5 px-4 py-3">
                      {questions.map((q, idx) => (
                        <li key={q.id} className="text-sm">
                          <p className="text-slate-200">
                            <span className="mr-2 font-mono text-xs text-slate-400">{idx + 1}.</span>
                            {q.question}
                          </p>
                          <p className="mt-1 text-xs text-slate-400">
                            {q.type === 'multiple_choice' ? 'Several choices' : 'Single choice'} · {q.options.join(' / ')}
                            {q.required ? ' · Required' : ''}
                          </p>
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
              );
            })}
          </div>

          <div className="flex gap-2">
            <Button variant="outline" className="border-white/10" onClick={() => setStep(2)}>
              Back
            </Button>
            <Button
              className="bg-primary text-white hover:bg-primary/90"
              onClick={() => {
                setError('');
                setStep(4);
              }}
            >
              Continue to Send
            </Button>
          </div>
        </div>
      )}

      {step === 4 && selected && (
        <div className="space-y-6">
          <div>
            <h2 className="text-lg font-semibold text-white">Send assessment</h2>
            <p className="text-sm text-slate-400">
              Check the contact, due date and reminders. The questions cannot be changed after sending.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-4 rounded-xl border border-white/10 bg-slate-900/50 p-5 sm:grid-cols-2">
            <label className="block text-sm">
              <span className="text-xs font-bold uppercase tracking-widest text-slate-400">Recipient email</span>
              <Input
                value={selected.primaryContactEmail || ''}
                readOnly
                aria-readonly="true"
                placeholder="No contact email yet: an administrator adds it from the vendor list"
                className="mt-2 border-white/10 bg-black/20 text-slate-300"
              />
              <span className="mt-1 block text-xs text-slate-400">
                Recipient is the vendor&apos;s contact. An administrator can change it from the vendor list (Change contact).
              </span>
            </label>
            <label className="block text-sm">
              <span className="text-xs font-bold uppercase tracking-widest text-slate-400">Due in (days)</span>
              <Input
                type="number"
                min={1}
                max={MAX_DUE_IN_DAYS}
                step={1}
                inputMode="numeric"
                value={dueInDaysText}
                onChange={(e) => setDueInDaysText(e.target.value)}
                onBlur={() => setDueInDaysText(String(clampDueInDays(dueInDaysText)))}
                className="mt-2 border-white/10 bg-black/20 text-white"
              />
            </label>
            <div className="block text-sm sm:col-span-2">
              <span id="wizard-reminder-label" className="text-xs font-bold uppercase tracking-widest text-slate-400">Reminder schedule</span>
              <SelectMenu
                aria-labelledby="wizard-reminder-label"
                className="mt-2 block w-full"
                value={reminderId}
                onChange={(next) => setReminderId(next as ReminderScheduleId)}
                options={REMINDER_SCHEDULES.map((s) => ({ value: s.id, label: s.label }))}
              />
              <p className="mt-1 text-xs text-slate-400">
                Automatic reminders are sent by email when email delivery is enabled for your workspace. You can always send a reminder manually from the tracker.
              </p>
            </div>
            {answerReuseOn && (
              <label className="flex items-start gap-3 text-sm sm:col-span-2">
                <input
                  type="checkbox"
                  checked={allowAnswerReuse}
                  onChange={(e) => setAllowAnswerReuse(e.target.checked)}
                  className="mt-1 h-4 w-4 shrink-0 rounded border-white/20 bg-black/20"
                />
                <span>
                  <span className="font-medium text-slate-100">Let this vendor reuse their earlier answers</span>
                  <span className="mt-1 block text-xs text-slate-400">
                    For questions that have not changed, the vendor sees the answer they last submitted to you and can
                    choose to use it again. Nothing is filled in for them, and they never see another company's answers.
                  </span>
                </span>
              </label>
            )}
          </div>

          <div className="rounded-xl border border-white/10 bg-black/20 p-4 text-sm text-slate-300">
            <p className="text-xs font-bold uppercase tracking-widest text-slate-400">Email preview</p>
            <p className="mt-2 font-medium text-slate-100">
              Security assessment request — {selected.name}
            </p>
            <p className="mt-2 whitespace-pre-wrap text-slate-400">
              {`${selected.name} has been asked to complete a security assessment (${selectionNames}).\n\nDue in ${dueInDays} day(s). Reminders: ${reminderScheduleById(reminderId).label}.\n\nThe email includes the vendor’s private link.`}
            </p>
            <p className="mt-3 text-xs text-slate-400">
              {uniqueQuestions} questions{activeTier ? ` · ${activeTier} assessment` : ''}
            </p>
          </div>

          {sendBanner && (
            <p
              className={
                sendBanner.tone === 'ok' ? 'text-sm text-emerald-300' : 'text-sm text-amber-200'
              }
            >
              {sendBanner.text}
            </p>
          )}
          {error && <p className="text-sm text-rose-300">{error}</p>}

          <div className="flex gap-2">
            <Button variant="outline" className="border-white/10" onClick={() => setStep(3)}>
              Back to review
            </Button>
            <Button
              className="bg-primary text-white hover:bg-primary/90"
              disabled={saving}
              onClick={() => void createAssessment()}
            >
              {saving ? 'Sending…' : 'Send assessment'}
            </Button>
          </div>
        </div>
      )}
    </PageShell>
  );
}
