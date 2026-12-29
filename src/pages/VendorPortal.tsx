import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { usePageTitle } from '../lib/pageTitle';
import { PortalAiFileNotice, portalAiFileNoticeShown } from '../components/portal/PortalAiFileNotice';
import { useParams } from 'react-router-dom';
import { FieldPath, deleteField, doc, onSnapshot, updateDoc } from 'firebase/firestore';
import { signInWithCustomToken } from 'firebase/auth';
import { 
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2, 
  Upload, 
  Send, 
  Loader2, 
  AlertTriangle,
  Lock,
  Save,
  FileText,
  X,
  Circle,
  Clock,
  Download,
  Link2Off,
  RotateCcw,
  WifiOff,
} from 'lucide-react';
import { getPortalAuth, getPortalAuthHeaders, getPortalDb } from '../lib/vendor/portalAuth';
import { portalLinkKeyFromLocation } from '../lib/vendor/portalLinkKey';
import { classifyPortalSessionFailure, type PortalSessionFailure } from '../lib/vendor/portalSessionError';
import { Button } from '../components/ui/button';
import { cn } from '../lib/utils';
import { useMediaQuery } from '../lib/useMediaQuery';
import type { AnswerValue } from '../lib/vendor/types';
import { CheckSquare, Square } from 'lucide-react';
import {
  categoryProgress,
  isAnswered,
  overallProgressPct,
  QUESTION_CATEGORIES,
  type PortalQuestion,
} from '../lib/vendor/questionBank';
import { uploadPortalEvidence, requestPortalEvidenceValidate, fetchPortalEvidenceDownloadUrl, type UploadedEvidence } from '../lib/vendor/evidenceUpload';
import { UPLOADS_OFF_NOTICE } from '../lib/uploadsSwitch';
import { AI_NEEDS_CHECKED_FILE, uploadErrorForPeople } from '../lib/vendor/evidenceStatusCopy';
import { PortalEvidenceFiles } from '../components/portal/PortalEvidenceFiles';
import { uploadEvidenceBatch } from '../lib/vendor/evidenceBatch';
import {
  hasPendingEvidenceScan,
  portalEvidenceDisplayState,
  trustedEvidenceFileNames,
  type EvidenceState,
  type EvidenceTrustMap,
  EVIDENCE_STATES,
} from '../lib/vendor/evidenceTrust';
import { syncVendorAfterAssessmentProgress } from '../lib/vendor/syncVendorAssessment';
import { assessmentDueDay, formatDueDay } from '../lib/vendor/dueDate';
import {
  buildPortalAutosavePatch,
  isReceiptMode,
} from '../lib/vendor/assessmentLifecycle';
import {
  attestationsComplete,
  effectiveAnswersForProgress,
  type AnswerProposal,
  type PortalAttestations,
} from '../lib/vendor/portalProposals';
import {
  firstUnansweredRequired,
  missingRequiredCount,
  orderPortalQuestions,
  portalReviewSummary,
} from '../lib/vendor/portalReview';
import {
  answerNeedsExplanation,
  browserStorage,
  exemptGapAnswers,
  explanationsStillNeeded,
} from '../lib/vendor/portalGapNotes';
import { whyWeAsk } from '../lib/vendor/questionRationale';
import { createAuditBatcher } from '../lib/auditClient';
import { startProjectedTrustRefresh } from '../lib/vendor/projectedTrustRefresh';
import { isFeatureEnabled } from '../lib/featureFlags';
import {
  NO_PREVIOUS_ANSWERS,
  fetchPreviousAnswers,
  previousAnswersDateLabel,
  suggestionForQuestion,
  type PreviousAnswers,
} from '../lib/vendor/previousAnswers';
import { PreviousAnswerHint } from '../components/portal/PreviousAnswerHint';
import {
  PORTAL_GRADIENT_BAR,
  PORTAL_GRADIENT_TEXT,
  PortalBrandMark,
  PortalGlow,
  PortalMessageCard,
  PortalPage,
  PortalTopicIcon,
  type PortalBranding,
} from '../components/portal/PortalShell';
import { PortalKeepAndShare } from '../components/portal/PortalKeepAndShare';
import {
  DRAFT_MAP_NAMES,
  baselineAfterWrite,
  draftFieldChanges,
  mergeRemoteDraft,
  toDraftMaps,
  type DraftMaps,
} from '../lib/vendor/portalSharedDraft';
import {
  buildColleagueLink,
  buildColleagueMailto,
  colleagueQuestionFromLocation,
} from '../lib/vendor/portalColleague';
import { downloadAnswersCopyPdf, submissionTimeOnRecord } from '../lib/vendor/portalAnswersCopy';

type AnswersMap = Record<string, AnswerValue | string | string[] | undefined>;
type CommentsMap = Record<string, string>;
type EvidenceMap = Record<string, UploadedEvidence[]>;

export function VendorPortal() {
  usePageTitle('Vendor questionnaire');
  const narrowScreen = useMediaQuery('(max-width: 1023px)');
  // The manifest makes a home-screen icon open the customer app, where a vendor has
  // no account. Without it the icon opens this questionnaire, as a bookmark does.
  useEffect(() => {
    const manifest = document.querySelector('link[rel="manifest"]');
    const parent = manifest?.parentNode;
    manifest?.remove();
    return () => { if (manifest && parent) parent.appendChild(manifest); };
  }, []);
  const { assessmentId } = useParams();
  const [assessment, setAssessment] = useState<any>(null);
  const [assessmentReadMode, setAssessmentReadMode] = useState<'direct' | 'projected'>('projected');
  // No-upload launch: off unless /api/portal/session reports uploadsEnabled === true.
  // Comes from the server (no extra Firestore listener in the #124 projected portal).
  // The rules and evidence routes enforce the switch; this only drives the UI.
  const [uploadsOn, setUploadsOn] = useState(false);
  // The requesting company's AI review may read uploaded files (#437): said beside the upload button.
  const [aiFileReading, setAiFileReading] = useState(false);
  const [questions, setQuestions] = useState<PortalQuestion[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [portalAccess, setPortalAccess] = useState<PortalSessionFailure | 'ready'>('ready');
  const [activeCategory, setActiveCategory] = useState<string>(QUESTION_CATEGORIES[0]);
  const [questionIndex, setQuestionIndex] = useState(0);
  // The "Review and submit" step: reachable from every question, and where a
  // returning vendor lands once every required question has an answer.
  const [reviewStep, setReviewStep] = useState(false);
  const [answers, setAnswers] = useState<AnswersMap>({});
  const [comments, setComments] = useState<CommentsMap>({});
  const [evidence, setEvidence] = useState<EvidenceMap>({});
  // "No" or "Partially" answers that were already saved without an explanation
  // when this browser first opened the questionnaire; they stay submittable.
  const [gapExempt, setGapExempt] = useState<ReadonlySet<string>>(() => new Set());
  // Latest values for work that outlives one render (a batch of uploads).
  const answersRef = useRef(answers);
  answersRef.current = answers;
  const commentsRef = useRef(comments);
  commentsRef.current = comments;
  const evidenceRef = useRef(evidence);
  evidenceRef.current = evidence;
  const assessmentIdRef = useRef(assessmentId);
  assessmentIdRef.current = assessmentId;
  // What the server last held, as far as this browser knows (#436 B8). A save
  // writes only what differs from it, so a colleague working on the same link
  // in another browser does not lose answers to this one, and the other way round.
  const draftBaseline = useRef<DraftMaps>(toDraftMaps(null));
  // The questions that were changed from another browser since the vendor last looked.
  const [changedElsewhere, setChangedElsewhere] = useState<string[]>([]);
  const lastSharedRefreshAt = useRef(0);
  // Saves of this browser the server has confirmed. A check for answers saved
  // elsewhere is only compared when none was confirmed while it was under way.
  const draftSavesConfirmed = useRef(0);
  // One check at a time: a second caller gets the result of the one under way.
  const sharedRefreshInFlight = useRef<Promise<'unchanged' | 'changed' | 'submitted' | 'failed'> | null>(null);
  // Answers arrived from elsewhere since the person last opened the review step.
  const unseenFromElsewhere = useRef(false);
  const submitUnderWay = useRef(false);
  // The page holds a submitted record: a check that began before that must not change it.
  const submittedHeld = useRef(false);
  // Entries in a save that the server has not confirmed yet ("map/key" -> saves under way).
  const draftKeysInFlight = useRef<Map<string, number>>(new Map());
  const refreshSharedDraftRef = useRef<(() => Promise<'unchanged' | 'changed' | 'submitted' | 'failed'>) | null>(null);
  const persistDraftRef = useRef<(() => Promise<void>) | null>(null);
  // The record's status as last read, for a save that is already running when it changes.
  const recordStatus = useRef<string | undefined>(undefined);
  recordStatus.current = typeof assessment?.status === 'string' ? assessment.status : undefined;
  const [copyFailed, setCopyFailed] = useState(false);
  const [trustHints, setTrustHints] = useState<Record<string, EvidenceState>>({});
  // Backend-written scan/trust records, read with the assessment so file status
  // survives a reload (#124 acceptance finding 1).
  const [trustMap, setTrustMap] = useState<EvidenceTrustMap>({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  // #124 F10: portal audit events are batched (one request per batch, not per
  // answer) so fast navigation can't exhaust the audit rate limit and drop
  // events. Portal auth headers only (GitHub #63).
  const [portalAudit] = useState(() => createAuditBatcher({ getAuthHeaders: getPortalAuthHeaders }));
  useEffect(() => {
    const flushOnHide = () => {
      if (document.visibilityState === 'hidden') void portalAudit.flush({ keepalive: true });
    };
    const flushOnPageHide = () => void portalAudit.flush({ keepalive: true });
    document.addEventListener('visibilitychange', flushOnHide);
    window.addEventListener('pagehide', flushOnPageHide);
    return () => {
      document.removeEventListener('visibilitychange', flushOnHide);
      window.removeEventListener('pagehide', flushOnPageHide);
      void portalAudit.flush({ keepalive: true });
    };
  }, [portalAudit]);
  const [isSuccess, setIsSuccess] = useState(false);
  const [started, setStarted] = useState(false);
  // On a phone or tablet the topics stand in a row that scrolls sideways: keep the current one in view.
  const topicStripRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const strip = topicStripRef.current;
    const current = strip?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!strip || !current || strip.scrollWidth <= strip.clientWidth) return;
    strip.scrollLeft = current.offsetLeft - (strip.clientWidth - current.offsetWidth) / 2;
  }, [activeCategory, reviewStep, started, isLoading]);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [showSavingLabel, setShowSavingLabel] = useState(false);
  // Stays true while a failed save is tried again, until one succeeds.
  const [saveFailed, setSaveFailed] = useState(false);
  useEffect(() => {
    if (saveState === 'error') setSaveFailed(true);
    if (saveState === 'saved') setSaveFailed(false);
  }, [saveState]);
  const [uploadError, setUploadError] = useState('');
  const [uploading, setUploading] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  // A file dropped beside the box (or while one is uploading) must not make the
  // browser open it and replace the page, which would lose unsaved answers.
  useEffect(() => {
    const keepPage = (e: DragEvent) => {
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
      e.preventDefault();
      // Outside the upload box the pointer shows that a drop does nothing.
      const inBox = (e.target as Element | null)?.closest?.('[data-testid="portal-upload-drop"]');
      if (!inBox) e.dataTransfer.dropEffect = 'none';
    };
    window.addEventListener('dragover', keepPage);
    window.addEventListener('drop', keepPage);
    return () => {
      window.removeEventListener('dragover', keepPage);
      window.removeEventListener('drop', keepPage);
    };
  }, []);
  const [proposing, setProposing] = useState(false);
  const [proposals, setProposals] = useState<Record<string, AnswerProposal>>({});
  const proposalsRef = useRef(proposals);
  proposalsRef.current = proposals;
  const [attestations, setAttestations] = useState<PortalAttestations>({
    accuracy: false,
    authority: false,
  });
  const [attestedByName, setAttestedByName] = useState('');
  const [branding, setBranding] = useState<PortalBranding>({
    requesterOrgName: 'Requesting organization',
    requesterLogoUrl: null,
  });
  const fileInputRef = useRef<HTMLInputElement>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** An edit is waiting for its save (the short pause after the last change). */
  const saveWaiting = useRef(false);
  const savingLabelTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedClearTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let disposed = false;
    setIsLoading(true);
    setAssessment(null);
    setIsSuccess(false);
    setQuestions([]);
    setAnswers({});
    setComments({});
    setEvidence({});
    setGapExempt(new Set());
    setTrustMap({});
    setTrustHints({});
    setProposals({});
    setStarted(false);
    setAttestations({ accuracy: false, authority: false });
    setAttestedByName('');
    setQuestionIndex(0);
    setReviewStep(false);
    setUploadError('');
    draftBaseline.current = toDraftMaps(null);
    setChangedElsewhere([]);
    unseenFromElsewhere.current = false;
    submittedHeld.current = false;
    sharedRefreshInFlight.current = null;
    /**
     * Establish a session scoped to THIS assessment before reading anything.
     *
     * Previously this was a fire-and-forget signInAnonymously() in its own effect,
     * racing the fetch below. That session carried no notion of which assessment it
     * was for, so one portal link could reach every other open assessment's data and
     * evidence (docs/KNOWN_ISSUES.md #17 — confirmed live, not theoretical). The
     * server now mints a token carrying a portalAssessmentId claim, and the rules
     * compare it against the id in the path.
     *
     * The session returns a finite vendor projection from its existing server
     * read. Sign-in must resolve before any scoped Storage/write/scan operation.
     */
    const startPortalSession = async (): Promise<Record<string, unknown> | null> => {
      let res: Response;
      try {
        res = await fetch('/api/portal/session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ assessmentId, key: portalLinkKeyFromLocation(window.location) }),
        });
      } catch (err) {
        console.error('Portal session request did not reach the server', err);
        if (!disposed) setPortalAccess('unreachable');
        return null;
      }
      if (disposed) return null;
      if (!res.ok) {
        setPortalAccess(classifyPortalSessionFailure(res.status));
        return null;
      }
      const body = (await res.json().catch(() => null)) as {
        token?: string;
        assessment?: Record<string, unknown>;
        assessmentReadMode?: 'direct' | 'projected';
        uploadsEnabled?: boolean;
        aiFileReading?: boolean;
        branding?: {
          requesterOrgName?: string;
          requesterLogoUrl?: string | null;
          submitted?: boolean;
        };
      } | null;
      if (disposed) return null;
      if (!body?.token || !body.assessment || typeof body.assessment !== 'object' || Array.isArray(body.assessment)) {
        if (!disposed) setPortalAccess('unreachable');
        return null;
      }
      setUploadsOn(body.uploadsEnabled === true);
      setAiFileReading(portalAiFileNoticeShown(body));
      if (body.branding?.requesterOrgName) {
        setBranding({
          requesterOrgName: body.branding.requesterOrgName,
          requesterLogoUrl: body.branding.requesterLogoUrl || null,
        });
      }
      try {
        await signInWithCustomToken(getPortalAuth(), body.token);
      } catch (err) {
        console.error('Portal sign-in failed', err);
        if (!disposed) setPortalAccess('unreachable');
        return null;
      }
      if (disposed) return null;
      setAssessmentReadMode(body.assessmentReadMode === 'direct' ? 'direct' : 'projected');
      setPortalAccess('ready');
      return body.assessment;
    };

    const fetchAssessment = async () => {
      if (!assessmentId) {
        setPortalAccess('unavailable');
        setIsLoading(false);
        return;
      }
      const projectedAssessment = await startPortalSession();
      if (!projectedAssessment || disposed) {
        if (!disposed) setIsLoading(false);
        return;
      }
      try {
        const data = { ...projectedAssessment, id: assessmentId } as any;
        setAssessment(data);
        if (typeof data.requesterOrgName === 'string' && data.requesterOrgName) {
          setBranding((b) => ({
            requesterOrgName: data.requesterOrgName,
            requesterLogoUrl:
              typeof data.requesterLogoUrl === 'string' ? data.requesterLogoUrl : b.requesterLogoUrl,
          }));
        }

        let qs: PortalQuestion[] = [];
        if (Array.isArray(data.questions) && data.questions.length) {
          qs = data.questions.map((q: any, i: number) => ({
            id: q.id || `q_${i + 1}`,
            controlKey: q.controlKey || q.id || `legacy_q_${i + 1}`,
            category: q.category || 'Company Profile',
            question: q.question || q.text || 'Untitled question',
            type: (q.type as PortalQuestion['type']) || 'yesno',
            options: (q.options as AnswerValue[]) || ['Yes', 'No', 'Partially', 'Not Applicable'],
            required: q.required !== false,
          }));
        }

        setQuestions(qs);
        draftBaseline.current = toDraftMaps(data);
        setGapExempt(
          exemptGapAnswers(
            assessmentId,
            qs,
            // The saved answers as stored, including one whose AI suggestion is
            // still waiting for the vendor: confirming it later must not turn an
            // answer from before this check into a blocker.
            (data.answers || {}) as Record<string, unknown>,
            (data.comments || {}) as Record<string, string>,
            (data.evidenceByQuestion || {}) as Record<string, unknown>,
            browserStorage(),
          ),
        );
        if (data.answers) setAnswers(data.answers);
        if (data.comments) setComments(data.comments);
        if (data.evidenceByQuestion) setEvidence(data.evidenceByQuestion);
        if (data.evidenceTrustByStoragePath && typeof data.evidenceTrustByStoragePath === 'object') {
          setTrustMap(data.evidenceTrustByStoragePath as EvidenceTrustMap);
        }
        if (data.answerProposals && typeof data.answerProposals === 'object') {
          setProposals(data.answerProposals as Record<string, AnswerProposal>);
        }
        // Sent back to the vendor after a submit (correction or remediation): the
        // earlier attestation covered the earlier answers, so it must be given again.
        const reopened = Boolean(
          data.correctionReopenedAt || data.completedAt || data.decisionOutcome === 'remediate',
        );
        if (data.attestations && typeof data.attestations === 'object') {
          setAttestations({
            accuracy: !reopened && Boolean(data.attestations.accuracy),
            authority: !reopened && Boolean(data.attestations.authority),
            attestedAt: data.attestations.attestedAt,
            attestedByName: data.attestations.attestedByName,
          });
          if (data.attestations.attestedByName) setAttestedByName(String(data.attestations.attestedByName));
        }
        if (isReceiptMode(data)) {
          setIsSuccess(true);
        } else if (data.progressPct > 0 || data.progress > 0) {
          setStarted(true);
        }
        if (qs.length) setActiveCategory(qs[0].category);
        // A returning vendor continues where work is left: the first required
        // question without an answer, or the review step when none is left.
        if (qs.length && !isReceiptMode(data) && (data.progressPct > 0 || data.progress > 0)) {
          const effective = effectiveAnswersForProgress(
            (data.answers || {}) as Parameters<typeof effectiveAnswersForProgress>[0],
            (data.answerProposals || {}) as Record<string, AnswerProposal>,
          );
          const open = firstUnansweredRequired(orderPortalQuestions(qs), effective);
          if (open) {
            setActiveCategory(open.category);
            setQuestionIndex(Math.max(0, qs.filter((q) => q.category === open.category).findIndex((q) => q.id === open.id)));
          } else if (!reopened) {
            setReviewStep(true);
          }
          // Reopened with every answer in place: start at question 1 so the vendor
          // looks at the answers again instead of landing on Submit.
        }
        // A link passed on by a colleague names the question it is about (#436 B8).
        const sharedQuestionId = isFeatureEnabled('portalKeepAndShare')
          ? colleagueQuestionFromLocation(window.location)
          : '';
        const sharedQuestion =
          sharedQuestionId && !isReceiptMode(data) ? qs.find((q) => q.id === sharedQuestionId) : undefined;
        if (sharedQuestion) {
          setStarted(true);
          setReviewStep(false);
          setActiveCategory(sharedQuestion.category);
          setQuestionIndex(
            Math.max(0, qs.filter((q) => q.category === sharedQuestion.category).findIndex((q) => q.id === sharedQuestion.id)),
          );
        }
      } catch (err) {
        console.error('Failed to load assessment', err);
      } finally {
        if (!disposed) setIsLoading(false);
      }
    };
    fetchAssessment();
    return () => {
      disposed = true;
      saveWaiting.current = false;
      if (saveTimer.current) clearTimeout(saveTimer.current);
      if (savingLabelTimer.current) clearTimeout(savingLabelTimer.current);
      if (savedClearTimer.current) clearTimeout(savedClearTimer.current);
    };
  }, [assessmentId]);

  // Safe documents keep the existing scan listener. Historical private-field
  // documents use the bounded scoped projection refresh instead. Only the
  // authoritative trust map changes; pending vendor edits are never replaced.
  const awaitingScan = useMemo(
    () => hasPendingEvidenceScan(evidence, trustMap, trustHints),
    [evidence, trustMap, trustHints]
  );
  const assessmentLoaded = assessment?.id === assessmentId;
  useEffect(() => {
    if (!assessmentId || !assessmentLoaded || !awaitingScan || portalAccess !== 'ready' || isSuccess) return;
    if (assessmentReadMode === 'projected') {
      let disposed = false;
      const stop = startProjectedTrustRefresh(async () => {
          const headers = await getPortalAuthHeaders({ 'Content-Type': 'application/json' });
          if (disposed) throw new Error('Disposed');
          const res = await fetch('/api/portal/assessment-view', {
            method: 'POST', headers, body: JSON.stringify({ assessmentId }),
          });
          if (!res.ok) throw new Error('Scan refresh failed');
          const body = await res.json();
          const map = body.assessment?.evidenceTrustByStoragePath;
          if (!map || typeof map !== 'object' || Array.isArray(map)) throw new Error('Invalid trust response');
          return map as EvidenceTrustMap;
      }, setTrustMap, setUploadError);
      return () => { disposed = true; stop(); };
    }
    const unsubscribe = onSnapshot(
      doc(getPortalDb(), 'assessments', assessmentId),
      (snap) => {
        const map = snap.data()?.evidenceTrustByStoragePath;
        if (map && typeof map === 'object') setTrustMap(map as EvidenceTrustMap);
      },
      (err) => console.error('Scan status listener failed', err)
    );
    return unsubscribe;
  }, [assessmentId, assessmentLoaded, awaitingScan, portalAccess, assessmentReadMode, isSuccess]);

  // Answer reuse: the vendor's own earlier answers to this same customer, offered
  // per question. One request per visit, and none at all while the feature is off.
  const [previousAnswers, setPreviousAnswers] = useState<PreviousAnswers>(NO_PREVIOUS_ANSWERS);
  useEffect(() => {
    if (!isFeatureEnabled('vendorAnswerReuse')) return;
    // A different questionnaire never keeps the last one's suggestions.
    setPreviousAnswers(NO_PREVIOUS_ANSWERS);
    if (!assessmentId || !assessmentLoaded || portalAccess !== 'ready' || isSuccess) return;
    let disposed = false;
    void fetchPreviousAnswers(assessmentId, getPortalAuthHeaders).then((result) => {
      if (!disposed) setPreviousAnswers(result);
    });
    return () => {
      disposed = true;
    };
  }, [assessmentId, assessmentLoaded, portalAccess, isSuccess]);

  const categoryQs = useMemo(
    () => questions.filter((q) => q.category === activeCategory),
    [questions, activeCategory]
  );

  const currentQuestion = categoryQs[questionIndex] || categoryQs[0];
  const progressAnswers = useMemo(
    () => effectiveAnswersForProgress(answers, proposals),
    [answers, proposals]
  );
  const progress = overallProgressPct(questions, progressAnswers);
  const catStats = categoryProgress(questions, progressAnswers);

  const armSave = useCallback((delayMs: number) => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveWaiting.current = true;
    saveTimer.current = setTimeout(() => {
      saveWaiting.current = false;
      void persistDraftRef.current?.();
    }, delayMs);
  }, []);

  // A save always sends what the page holds at the moment it runs, never a copy
  // taken when it was scheduled: answers taken in from a colleague in between
  // (#436 B8) must not be undone by a save that was already waiting.
  const persistDraft = useCallback(
    async () => {
      if (!assessmentId || !assessment) return;
      let filesHeldBack = false;
      // A question's files are saved as one list. Before a changed list goes
      // out, files a colleague attached meanwhile are taken in, so the list
      // written holds both people's files.
      if (
        uploadsOn &&
        draftFieldChanges(
          draftBaseline.current,
          toDraftMaps({ evidenceByQuestion: evidenceRef.current }),
          ['evidenceByQuestion'],
        ).length > 0
      ) {
        // A check already under way may have read the server before a colleague's
        // file arrived there: let it finish, then ask afresh.
        if (sharedRefreshInFlight.current) await sharedRefreshInFlight.current;
        const shared = await refreshSharedDraftRef.current?.();
        if (assessmentIdRef.current !== assessmentId || shared === 'submitted') return;
        // Without an answer the stored list is unknown: everything else is saved
        // now, the file list waits for the next try.
        filesHeldBack = shared !== 'unchanged' && shared !== 'changed';
      }
      const mapsToSave = uploadsOn && !filesHeldBack
        ? DRAFT_MAP_NAMES
        : DRAFT_MAP_NAMES.filter((name) => name !== 'evidenceByQuestion');
      const nextAnswers = answersRef.current;
      const nextComments = commentsRef.current;
      const nextEvidence = evidenceRef.current;
      if (savingLabelTimer.current) clearTimeout(savingLabelTimer.current);
      // Only show "Saving…" if the write takes longer than a short beat — avoids
      // flashing the label on every answer click.
      savingLabelTimer.current = setTimeout(() => setShowSavingLabel(true), 700);
      setSaveState('saving');
      try {
        const props = proposalsRef.current;
        const effective = effectiveAnswersForProgress(nextAnswers, props);
        const patch = buildPortalAutosavePatch({
          questions,
          answers: effective,
          comments: nextComments,
          evidenceByQuestion: nextEvidence,
          currentStatus: recordStatus.current,
        });
        // Only the questions this browser changed are written (#436 B8), each as
        // its own field, so answers saved from another browser on the same link stay.
        // No-upload launch: evidence is left out so stored rows stay untouched.
        const changes = draftFieldChanges(
          draftBaseline.current,
          toDraftMaps({
            answers: nextAnswers,
            comments: nextComments,
            evidenceByQuestion: nextEvidence,
            answerProposals: props,
          }),
          mapsToSave,
        );
        const fieldWrites: unknown[] = changes.flatMap((change) => [
          new FieldPath(change.map, change.key),
          change.value === undefined ? deleteField() : change.value,
        ]);
        const inFlight = draftKeysInFlight.current;
        const flightKeys = changes.map((change) => `${change.map}/${change.key}`);
        for (const key of flightKeys) inFlight.set(key, (inFlight.get(key) || 0) + 1);
        try {
          await updateDoc(
            doc(getPortalDb(), 'assessments', assessmentId),
            'progressPct', patch.progressPct,
            'progress', patch.progress,
            'status', patch.status,
            'updatedAt', patch.updatedAt,
            ...fieldWrites,
          );
          // Baseline and "no longer under way" change together, with nothing awaited between.
          draftBaseline.current = baselineAfterWrite(draftBaseline.current, changes);
          draftSavesConfirmed.current += 1;
          // The person may have changed an answer back while this save was on
          // its way; then nothing looked different to the save after it. What
          // the page holds now is compared once more and saved if it differs.
          const stillDiffers = draftFieldChanges(
            draftBaseline.current,
            toDraftMaps({
              answers: answersRef.current,
              comments: commentsRef.current,
              evidenceByQuestion: evidenceRef.current,
              answerProposals: proposalsRef.current,
            }),
            uploadsOn ? DRAFT_MAP_NAMES : DRAFT_MAP_NAMES.filter((name) => name !== 'evidenceByQuestion'),
          ).length > 0;
          if (stillDiffers && assessmentIdRef.current === assessmentId) {
            armSave(filesHeldBack ? 10_000 : 300);
          }
        } finally {
          for (const key of flightKeys) {
            const count = (inFlight.get(key) || 1) - 1;
            if (count > 0) inFlight.set(key, count);
            else inFlight.delete(key);
          }
        }
        if (patch.progressPct > 0 && assessment.vendorId && assessment.organizationId) {
          void syncVendorAfterAssessmentProgress(
            assessment.organizationId,
            assessment.vendorId,
            false
          );
        }
        if (savingLabelTimer.current) clearTimeout(savingLabelTimer.current);
        setShowSavingLabel(false);
        if (filesHeldBack) {
          setSaveState('error');
          return;
        }
        setSaveState('saved');
        if (savedClearTimer.current) clearTimeout(savedClearTimer.current);
        savedClearTimer.current = setTimeout(() => setSaveState('idle'), 1600);
      } catch (err) {
        console.error(err);
        if (savingLabelTimer.current) clearTimeout(savingLabelTimer.current);
        setShowSavingLabel(false);
        setSaveState('error');
      }
    },
    [assessmentId, assessment, questions, uploadsOn, armSave]
  );

  persistDraftRef.current = persistDraft;

  // Callers put the new value in its ref first; the save reads the refs when it runs.
  const scheduleSave = useCallback(
    // Longer debounce so rapid answer changes coalesce into one write.
    () => armSave(1200),
    [armSave]
  );

  // Leaving the page or switching apps does not wait for the pause: the save goes out now.
  useEffect(() => {
    const saveOnHide = () => {
      if (document.visibilityState !== 'hidden' || !saveWaiting.current || submitUnderWay.current) return;
      saveWaiting.current = false;
      if (saveTimer.current) clearTimeout(saveTimer.current);
      void persistDraftRef.current?.();
    };
    document.addEventListener('visibilitychange', saveOnHide);
    return () => document.removeEventListener('visibilitychange', saveOnHide);
  }, []);

  // From here on the page shows, and copies, exactly what was submitted.
  const holdSubmitted = useCallback((sent: DraftMaps) => {
    submittedHeld.current = true;
    saveWaiting.current = false;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    draftBaseline.current = sent;
    answersRef.current = sent.answers as AnswersMap;
    commentsRef.current = sent.comments as CommentsMap;
    evidenceRef.current = sent.evidenceByQuestion as EvidenceMap;
    proposalsRef.current = sent.answerProposals as Record<string, AnswerProposal>;
    setAnswers(answersRef.current);
    setComments(commentsRef.current);
    setEvidence(evidenceRef.current);
    setProposals(proposalsRef.current);
  }, []);

  /**
   * Takes in what was saved from another browser on this same link (#436 B8):
   * a colleague the vendor passed the questionnaire to, or the vendor's own
   * second device. An answer this browser changed and has not saved yet is kept.
   */
  const checkSharedDraft = useCallback(async (): Promise<'unchanged' | 'changed' | 'submitted' | 'failed'> => {
    if (!assessmentId) return 'failed';
    lastSharedRefreshAt.current = Date.now();
    try {
      let remote: Record<string, unknown> | undefined;
      // The reply is only compared when no save of this browser was confirmed
      // while it was under way; otherwise an answer just saved here could look
      // removed elsewhere. Entries in a save still under way are left out of
      // the comparison altogether: the reply may or may not hold them yet.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const confirmedBefore = draftSavesConfirmed.current;
        // Submit waits for this answer, so it must not wait for ever: the limit
        // covers the reply's body too, not only its first bytes.
        const giveUp = new AbortController();
        const giveUpTimer = setTimeout(() => giveUp.abort(), 15_000);
        let body: { assessment?: Record<string, unknown> } | null;
        try {
          const res = await fetch('/api/portal/assessment-view', {
            method: 'POST',
            headers: await getPortalAuthHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({ assessmentId }),
            signal: giveUp.signal,
          });
          if (!res.ok) return 'failed';
          body = (await res.json().catch(() => null)) as { assessment?: Record<string, unknown> } | null;
        } finally {
          clearTimeout(giveUpTimer);
        }
        const candidate = body?.assessment;
        if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return 'failed';
        if (draftSavesConfirmed.current === confirmedBefore) {
          remote = candidate;
          break;
        }
      }
      if (!remote) return 'failed';
      if (assessmentIdRef.current !== assessmentId) return 'failed';
      if (submittedHeld.current) return 'submitted';
      if (typeof remote.status === 'string' && isReceiptMode(remote)) {
        // Somebody else on this link submitted it: this browser shows the receipt
        // too, and holds what was submitted, not its own draft, so the copy of the
        // answers matches the record.
        holdSubmitted(toDraftMaps({
          answers: remote.answers ?? answersRef.current,
          comments: remote.comments ?? commentsRef.current,
          evidenceByQuestion: remote.evidenceByQuestion ?? evidenceRef.current,
          answerProposals: remote.answerProposals ?? proposalsRef.current,
        }));
        const signed = remote.attestations as { attestedByName?: unknown } | undefined;
        setAttestedByName(typeof signed?.attestedByName === 'string' ? signed.attestedByName : '');
        setAssessment((current: Record<string, unknown> | null) =>
          current ? { ...current, ...remote, id: assessmentId } : current);
        setIsSuccess(true);
        return 'submitted';
      }
      // Once anyone has started, the record is "In Progress" and never goes back:
      // a save from here that still said "Sent" would be refused.
      if (remote.status === 'In Progress') {
        recordStatus.current = 'In Progress';
        setAssessment((current: Record<string, unknown> | null) =>
          current && current.status !== 'In Progress' ? { ...current, status: 'In Progress' } : current);
      }
      // A map the answer does not carry is treated as unchanged, never as emptied.
      const baseline = draftBaseline.current;
      const remoteMaps = toDraftMaps({
        answers: remote.answers ?? baseline.answers,
        comments: remote.comments ?? baseline.comments,
        evidenceByQuestion: remote.evidenceByQuestion ?? baseline.evidenceByQuestion,
        answerProposals: remote.answerProposals ?? baseline.answerProposals,
      });
      const result = mergeRemoteDraft({
        local: toDraftMaps({
          answers: answersRef.current,
          comments: commentsRef.current,
          evidenceByQuestion: evidenceRef.current,
          answerProposals: proposalsRef.current,
        }),
        baseline,
        remote: remoteMaps,
        skip: (map, key) => draftKeysInFlight.current.has(`${map}/${key}`),
      });
      draftBaseline.current = result.baseline;
      if (!result.takenQuestionIds.length) return 'unchanged';
      answersRef.current = result.merged.answers as AnswersMap;
      commentsRef.current = result.merged.comments as CommentsMap;
      evidenceRef.current = result.merged.evidenceByQuestion as EvidenceMap;
      proposalsRef.current = result.merged.answerProposals as Record<string, AnswerProposal>;
      setAnswers(answersRef.current);
      setComments(commentsRef.current);
      setEvidence(evidenceRef.current);
      setProposals(proposalsRef.current);
      const trust = remote.evidenceTrustByStoragePath;
      if (trust && typeof trust === 'object' && !Array.isArray(trust)) setTrustMap(trust as EvidenceTrustMap);
      setChangedElsewhere((ids) => [...new Set([...ids, ...result.takenQuestionIds])]);
      unseenFromElsewhere.current = true;
      return 'changed';
    } catch (err) {
      console.error('Could not check for answers saved elsewhere', err);
      return 'failed';
    }
  }, [assessmentId, holdSubmitted]);
  const refreshSharedDraft = useCallback(() => {
    if (!sharedRefreshInFlight.current) {
      const check = checkSharedDraft().finally(() => {
        if (sharedRefreshInFlight.current === check) sharedRefreshInFlight.current = null;
      });
      sharedRefreshInFlight.current = check;
    }
    return sharedRefreshInFlight.current;
  }, [checkSharedDraft]);
  refreshSharedDraftRef.current = refreshSharedDraft;

  // Coming back to the tab is when a colleague's answers are most likely waiting.
  const sharedRefreshActive = assessment?.id === assessmentId && started && !isSuccess && portalAccess === 'ready';
  useEffect(() => {
    if (!sharedRefreshActive) return;
    const onReturn = () => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - lastSharedRefreshAt.current < 15_000) return;
      void refreshSharedDraft();
    };
    document.addEventListener('visibilitychange', onReturn);
    window.addEventListener('focus', onReturn);
    // And twice a minute while the page is being looked at, so two people
    // working at the same time see each other's answers without leaving the tab.
    const every = window.setInterval(onReturn, 30_000);
    return () => {
      document.removeEventListener('visibilitychange', onReturn);
      window.removeEventListener('focus', onReturn);
      window.clearInterval(every);
    };
  }, [sharedRefreshActive, refreshSharedDraft]);

  const setAnswer = (questionId: string, value: AnswerValue | string | string[]) => {
    const next = { ...answersRef.current, [questionId]: value };
    answersRef.current = next;
    setAnswers(next);
    scheduleSave();
  };

  const toggleMultiChoice = (questionId: string, option: string) => {
    const current = answers[questionId];
    const selected = Array.isArray(current) ? current : [];
    const next = selected.includes(option) ? selected.filter((o) => o !== option) : [...selected, option];
    setAnswer(questionId, next);
  };

  const setComment = (questionId: string, value: string) => {
    const next = { ...commentsRef.current, [questionId]: value };
    commentsRef.current = next;
    setComments(next);
    scheduleSave();
  };

  // The vendor chose to reuse an earlier answer. The earlier note comes along only
  // when the note box is still empty, so nothing typed today is replaced.
  const applyPreviousAnswer = (questionId: string, suggestion: { answer: string | string[]; comment?: string }) => {
    setAnswer(questionId, suggestion.answer);
    if (suggestion.comment && !(commentsRef.current[questionId] || '').trim()) {
      setComment(questionId, suggestion.comment);
    }
  };

  // Several files (picked or dropped) go up one after another. The question is
  // fixed when the batch starts; answers, comments and the file list are read
  // from refs at the moment each file finishes, so a file never replaces the
  // one before it and typing during the batch is not lost from the draft.
  const handleFiles = async (picked: FileList | File[] | null | undefined) => {
    const files = Array.from(picked || []);
    const question = currentQuestion;
    const batchAssessmentId = assessmentId;
    if (!files.length || !question || !assessmentId) return;
    if (uploading) {
      setUploadError('Wait for the current upload to finish, then add more files.');
      return;
    }
    if (!uploadsOn) {
      setUploadError(UPLOADS_OFF_NOTICE);
      return;
    }
    setUploadError('');
    setUploading(true);
    try {
      const { failures } = await uploadEvidenceBatch<UploadedEvidence>({
        files,
        getList: () => evidenceRef.current[question.id] || [],
        describeError: uploadErrorForPeople,
        uploadOne: async (file) => {
          const uploaded = await uploadPortalEvidence({
            orgId: assessment?.organizationId || '',
            vendorId: assessment?.vendorId || assessmentId,
            assessmentId,
            file,
            questionId: question.id,
          });
          let displayState: EvidenceState = 'uploaded';
          try {
            const validated = await requestPortalEvidenceValidate({
              assessmentId,
              storagePath: uploaded.storagePath,
            });
            if ((EVIDENCE_STATES as readonly string[]).includes(validated.state)) {
              displayState = validated.state as EvidenceState;
            }
          } catch {
            displayState = 'validation_pending';
          }
          setTrustHints((prev) => ({ ...prev, [uploaded.storagePath]: displayState }));
          return uploaded;
        },
        commitList: (list, uploaded) => {
          // The page moved to another assessment mid-batch: never write there.
          if (assessmentIdRef.current !== batchAssessmentId) return;
          const next = { ...evidenceRef.current, [question.id]: list };
          evidenceRef.current = next;
          setEvidence(next);
          scheduleSave();
          if (assessment?.organizationId) {
            portalAudit.enqueue({
              tenantId: assessment.organizationId,
              eventType: 'evidence.uploaded',
              objectType: 'assessment',
              objectId: assessmentId,
              payload: {
                questionId: question.id,
                fileName: uploaded.fileName,
                contentType: uploaded.contentType,
              },
            });
          }
        },
      });
      if (failures.length) setUploadError(failures.join(' '));
    } finally {
      setUploading(false);
    }
  };

  const proposeFromEvidence = async () => {
    if (!currentQuestion || !assessmentId) return;
    // The server checks each file's recorded state again before any AI call.
    const files = trustedEvidenceFileNames(evidence[currentQuestion.id] || [], trustMap);
    if (!files.length) {
      setUploadError(AI_NEEDS_CHECKED_FILE);
      return;
    }
    setProposing(true);
    setUploadError('');
    try {
      const { getPortalAuth } = await import('../lib/vendor/portalAuth');
      const portalUser = getPortalAuth().currentUser;
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (portalUser) {
        headers.Authorization = `Bearer ${await portalUser.getIdToken()}`;
      }
      const res = await fetch('/api/ai/propose-answers', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          vendorName: assessment?.vendorName,
          assessmentId,
          evidenceFileNames: files,
          questions: [
            {
              id: currentQuestion.id,
              question: currentQuestion.question,
              options: currentQuestion.options,
            },
          ],
        }),
      });
      const body = (await res.json()) as {
        proposals?: Array<{
          questionId: string;
          proposedAnswer: string | string[];
          citation?: string;
          confidence?: number;
          sourceFileName?: string;
        }>;
      };
      const raw = body.proposals?.[0];
      if (!raw) throw new Error('No AI suggestion returned');
      const proposal: AnswerProposal = {
        questionId: currentQuestion.id,
        proposedAnswer: raw.proposedAnswer,
        citation: raw.citation,
        confidence: raw.confidence,
        sourceFileName: raw.sourceFileName || files[0],
        status: 'proposed',
        proposedAt: new Date().toISOString(),
      };
      const nextProps = { ...proposalsRef.current, [currentQuestion.id]: proposal };
      proposalsRef.current = nextProps;
      setProposals(nextProps);
      scheduleSave();
      if (assessment?.organizationId) {
        portalAudit.enqueue({
          tenantId: assessment.organizationId,
          eventType: 'answer.proposed',
          objectType: 'assessment',
          objectId: assessmentId,
          payload: {
            questionId: currentQuestion.id,
            confidence: proposal.confidence,
            sourceFileName: proposal.sourceFileName,
          },
        });
      }
    } catch (err: any) {
      setUploadError(err?.message || 'Could not suggest an answer from evidence.');
    } finally {
      setProposing(false);
    }
  };

  const confirmProposal = (status: 'accepted' | 'edited' | 'rejected', editedAnswer?: string) => {
    if (!currentQuestion) return;
    const existing = proposalsRef.current[currentQuestion.id];
    if (!existing) return;
    const nextProp: AnswerProposal = {
      ...existing,
      status,
      confirmedAt: new Date().toISOString(),
      proposedAnswer: status === 'edited' && editedAnswer ? editedAnswer : existing.proposedAnswer,
    };
    const nextProps = { ...proposalsRef.current, [currentQuestion.id]: nextProp };
    proposalsRef.current = nextProps;
    setProposals(nextProps);
    if (status === 'accepted' || status === 'edited') {
      const nextAnswers = {
        ...answersRef.current,
        [currentQuestion.id]: nextProp.proposedAnswer,
      };
      answersRef.current = nextAnswers;
      setAnswers(nextAnswers);
    }
    scheduleSave();
    if (assessment?.organizationId && assessmentId) {
      portalAudit.enqueue({
        tenantId: assessment.organizationId,
        eventType: status === 'rejected' ? 'answer.saved' : 'answer.confirmed',
        objectType: 'assessment',
        objectId: assessmentId,
        payload: { questionId: currentQuestion.id, status },
      });
    }
  };

  const handleSubmit = async () => {
    if (!assessmentId || submitUnderWay.current) return;
    submitUnderWay.current = true;
    // Busy from the first moment: the check before sending can take a second.
    setIsSubmitting(true);
    try {
      await submitChecked();
    } finally {
      submitUnderWay.current = false;
      setIsSubmitting(false);
    }
  };
  const submitChecked = async () => {
    if (!assessmentId) return;
    // The person who submits confirms every answer, so answers a colleague saved
    // while this page was open are shown first and never sent unseen (#436 B8).
    // A check already under way may have read the server before a colleague's
    // last save: let it finish, then ask afresh.
    if (sharedRefreshInFlight.current) await sharedRefreshInFlight.current;
    const shared = await refreshSharedDraft();
    if (shared === 'submitted') return;
    if (shared === 'failed') {
      setUploadError(
        'Could not check for answers saved from another browser. Nothing was sent. Wait a moment, then press Submit again.'
      );
      return;
    }
    if (shared === 'changed' || unseenFromElsewhere.current) {
      unseenFromElsewhere.current = false;
      setUploadError(
        'Answers were added from another browser while this page was open, for example by a colleague. Check the questions listed at the top of the page, then submit again.'
      );
      return;
    }
    // What the page holds now, not what it held when the button was drawn.
    const answers = answersRef.current;
    const comments = commentsRef.current;
    const evidence = evidenceRef.current;
    const proposals = proposalsRef.current;
    const effective = effectiveAnswersForProgress(answers, proposals);
    const missing = questions.filter((q) => q.required && !isAnswered(effective[q.id]));
    if (missing.length) {
      setUploadError(
        `Answer all required questions (${missing.length} remaining). Unconfirmed AI suggestions do not count.`
      );
      return;
    }
    const unexplained = explanationsStillNeeded(questions, effective, comments, evidence, gapExempt);
    if (unexplained.length) {
      setUploadError(
        `Add a short explanation to each "No" or "Partially" answer (${unexplained.length} remaining).`
      );
      return;
    }
    if (!attestationsComplete(attestations) || !attestedByName.trim()) {
      setUploadError('Confirm both attestations and enter your name before submit.');
      return;
    }
    setIsSubmitting(true);
    // Deliver queued answer/evidence audit events before the server records
    // assessment.submitted, so the audit trail keeps their order. Best effort:
    // flush never throws and never blocks the submission on audit failure.
    await portalAudit.flush();
    try {
      const attestationPayload = {
        ...attestations,
        accuracy: true,
        authority: true,
        attestedAt: new Date().toISOString(),
        attestedByName: attestedByName.trim(),
      };
      const response = await fetch('/api/portal/submit', {
        method: 'POST',
        headers: await getPortalAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          assessmentId,
          answers: effective,
          comments,
          evidenceByQuestion: evidence,
          attestations: attestationPayload,
          answerProposals: proposals,
        }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error || 'Submission failed.');
      }
      const submitted = await response.json().catch(() => null);
      if (submitted?.ok !== true) throw new Error('Submission acknowledgement unavailable.');
      const completedAt = typeof submitted.patch?.completedAt === 'string' ? submitted.patch.completedAt : null;
      if (!completedAt) {
        // The server recorded nothing for this request: a submission was already
        // there. The receipt is shown only if the record really is a submitted
        // one, with the answers it holds; otherwise nothing may look sent.
        if (sharedRefreshInFlight.current) await sharedRefreshInFlight.current;
        if ((await refreshSharedDraft()) !== 'submitted') {
          setUploadError(
            'Your submission could not be confirmed, so it is not marked as sent. Wait a moment, then press Submit again. If this message stays, contact the company that sent you the questionnaire.'
          );
        }
        return;
      }
      // An edit made while the submission was on its way is not part of it.
      // What the server says it stored comes first (it keeps its own file list
      // while uploads are off).
      const recorded = submitted.patch as Record<string, unknown>;
      holdSubmitted(toDraftMaps({
        answers: recorded.answers ?? effective,
        comments: recorded.comments ?? comments,
        evidenceByQuestion: recorded.evidenceByQuestion ?? evidence,
        answerProposals: recorded.answerProposals ?? proposals,
      }));
      setAssessment((current: Record<string, unknown> | null) => current ? {
        ...current, status: 'Under Review', portalOpen: false, completedAt,
        attestations: { ...attestationPayload, attestedAt: completedAt },
      } : current);
      setAttestedByName(attestationPayload.attestedByName);
      setIsSuccess(true);
    } catch (err) {
      console.error(err);
      setUploadError('Submission failed. The portal link may not have write access yet.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const goNext = () => {
    if (questionIndex < categoryQs.length - 1) {
      setQuestionIndex(questionIndex + 1);
      return;
    }
    const catIdx = QUESTION_CATEGORIES.indexOf(activeCategory as any);
    for (let i = catIdx + 1; i < QUESTION_CATEGORIES.length; i++) {
      const nextCat = QUESTION_CATEGORIES[i];
      if (questions.some((q) => q.category === nextCat)) {
        setActiveCategory(nextCat);
        setQuestionIndex(0);
        return;
      }
    }
  };

  // The vendor's own copy (#436 B8): what this page already shows them, nothing more.
  // Closed by the customer with no time of submission on record: nothing here may claim one.
  const closedUnsent = assessment?.status === 'Completed' && !submissionTimeOnRecord(assessment);
  const downloadAnswersCopy = () =>
    downloadAnswersCopyPdf({
      vendorName: typeof assessment?.vendorName === 'string' ? assessment.vendorName : undefined,
      requesterOrgName: branding.requesterOrgName,
      assessmentId,
      submittedAt: isSuccess ? submissionTimeOnRecord(assessment) : undefined,
      closed: isSuccess,
      dueAt: assessmentDueDay(assessment || {}) || undefined,
      attestedByName: attestedByName.trim() || undefined,
      questions: orderPortalQuestions(questions),
      // An AI suggestion the vendor has not confirmed is not their answer yet.
      answers: effectiveAnswersForProgress(answersRef.current, proposalsRef.current),
      comments: commentsRef.current,
      evidenceByQuestion: evidenceRef.current,
    });

  if (isLoading) {
    return (
      <div className="relative min-h-screen overflow-hidden bg-background flex flex-col items-center justify-center" role="status">
        <PortalGlow />
        <Loader2 className="relative h-8 w-8 text-primary-text animate-spin mb-3" aria-hidden="true" />
        <p className="relative text-sm text-slate-300">Loading secure questionnaire…</p>
      </div>
    );
  }

  if (!assessment || isSuccess) {
    const downloadReceipt = () => {
      const submittedAt = submissionTimeOnRecord(assessment) || 'Unknown';
      const body = [
        closedUnsent ? 'Guardentra vendor assessment — closed questionnaire' : 'Guardentra vendor assessment — submission receipt',
        '',
        `Requesting organization: ${branding.requesterOrgName}`,
        `Vendor: ${assessment?.vendorName || 'Vendor'}`,
        `Assessment reference: ${assessmentId}`,
        `Submitted at (UTC): ${submittedAt}`,
        `Status: ${assessment?.status || 'Under Review'}`,
        '',
        closedUnsent
          ? 'The requesting organization has closed this questionnaire. No time of submission is on record.'
          : 'Your responses were received. The requesting organization will review them.',
        'You do not need a Guardentra account. Keep this receipt for your records.',
        'If they ask for more information, they will send you a new portal link.',
      ].join('\n');
      const blob = new Blob([body], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `assessment-receipt-${assessmentId || 'unknown'}.txt`;
      a.click();
      URL.revokeObjectURL(url);
    };

    if (!isSuccess) {
      const unreachable = portalAccess === 'unreachable';
      return (
        <PortalPage>
          <PortalMessageCard
            icon={unreachable ? WifiOff : Link2Off}
            tone={unreachable ? 'warning' : 'danger'}
            title={unreachable ? 'Portal service unreachable' : 'Assessment link unavailable'}
            titleTestId={unreachable ? 'portal-service-unreachable' : 'portal-link-unavailable'}
          >
            <p className="mt-3 break-words text-balance text-slate-300">
              {unreachable
                ? 'We could not check your link just now. Please try again in a few minutes.'
                : 'Open the full link from your invitation email. If it still does not work, ask the company that sent it for a new one.'}
            </p>
            <Button type="button" className="mt-8 h-11 px-6" onClick={() => window.location.reload()}>
              <RotateCcw className="mr-2 h-4 w-4" aria-hidden="true" />
              Try again
            </Button>
          </PortalMessageCard>
        </PortalPage>
      );
    }

    const sentAt = submissionTimeOnRecord(assessment);
    const sentTime = sentAt ? Date.parse(sentAt) : NaN;
    const canDownloadAnswers = isFeatureEnabled('portalKeepAndShare') && questions.length > 0;
    const answeredCount = questions.filter((q) => isAnswered(progressAnswers[q.id])).length;
    const facts: [string, string][] = [];
    if (assessment?.vendorName) facts.push(['Vendor', String(assessment.vendorName)]);
    if (!closedUnsent && Number.isFinite(sentTime)) {
      facts.push(['Sent', new Date(sentTime).toLocaleString('en-US', {
        year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
      })]);
    }
    if (questions.length > 0) facts.push(['Answered', `${answeredCount} of ${questions.length} questions`]);

    return (
      <PortalPage
        branding={branding}
        footer={
          /* A vendor has no account, so this goes to the public homepage, not the app.
             "noreferrer" keeps the address of this private page out of that visit. */
          closedUnsent ? undefined : (
            <a
              href="/"
              rel="noreferrer"
              className="inline-flex min-h-11 items-center text-center text-slate-400 underline decoration-slate-600 underline-offset-4 hover:text-slate-200"
            >
              Check your own vendors with Guardentra
            </a>
          )
        }
      >
        <PortalMessageCard
          icon={closedUnsent ? Lock : CheckCircle2}
          tone={closedUnsent ? 'info' : 'success'}
          title={closedUnsent ? 'This questionnaire is closed' : 'Submission received'}
        >
          <p className="mt-3 break-words text-balance text-slate-300">
            {closedUnsent ? (
              <>
                <span className="font-medium text-white">{branding.requesterOrgName}</span> has closed it. Answers can no
                longer be changed.
              </>
            ) : (
              <>
                Thank you. Your answers are with{' '}
                <span className="font-medium text-white">{branding.requesterOrgName}</span> for review.
              </>
            )}
          </p>

          <dl className="mt-8 divide-y divide-white/10 rounded-xl border border-white/10 bg-background/60 text-left text-sm">
            {facts.map(([label, value]) => (
              <div key={label} className="flex items-baseline justify-between gap-4 px-4 py-3">
                <dt className="shrink-0 text-slate-400">{label}</dt>
                <dd className="min-w-0 break-words text-right font-medium text-white">{value}</dd>
              </div>
            ))}
            <div className="px-4 py-3 sm:flex sm:items-baseline sm:justify-between sm:gap-4">
              <dt className="shrink-0 text-slate-400">Reference</dt>
              <dd className="min-w-0 break-all font-mono text-xs text-slate-300 max-sm:mt-1 max-sm:text-[11px] sm:text-right">{assessmentId}</dd>
            </div>
          </dl>

          <div className={cn('mt-6 grid gap-3', canDownloadAnswers && 'sm:grid-cols-2')}>
            {canDownloadAnswers && (
              <Button
                type="button"
                className="h-11 w-full"
                data-testid="portal-receipt-download-copy"
                onClick={() => {
                  setCopyFailed(false);
                  void downloadAnswersCopy().catch((err) => {
                    console.error('Answer copy could not be created', err);
                    setCopyFailed(true);
                  });
                }}
              >
                <Download className="mr-2 h-4 w-4 shrink-0" aria-hidden="true" />
                Download answers
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              className="h-11 w-full border-white/20 bg-transparent text-slate-100 hover:bg-white/5"
              onClick={downloadReceipt}
            >
              <Download className="mr-2 h-4 w-4 shrink-0" aria-hidden="true" />
              Download receipt
            </Button>
          </div>
          {copyFailed && (
            <p className="mt-3 text-sm text-rose-300" role="alert">
              The copy could not be created. Please try again.
            </p>
          )}
          <p className="mt-6 break-words text-balance text-sm text-slate-400">
            You can close this page. The same link opens it again.
            {!closedUnsent && ` ${branding.requesterOrgName} will email you if they need more detail.`}
          </p>
        </PortalMessageCard>
      </PortalPage>
    );
  }

  if (!questions.length) {
    return (
      <PortalPage branding={branding}>
        <PortalMessageCard icon={AlertTriangle} tone="warning" title="Questionnaire unavailable">
          <p className="mt-3 break-words text-balance text-slate-300">
            This questionnaire has no questions in it. Ask {branding.requesterOrgName === 'Requesting organization' ? 'the company that sent it' : branding.requesterOrgName} to create a new one.
          </p>
        </PortalMessageCard>
      </PortalPage>
    );
  }

  if (!started) {
    const dueLabel = formatDueDay(assessmentDueDay(assessment));
    const topics = QUESTION_CATEGORIES.filter((cat) => catStats[cat].total > 0);
    const downloadInstructions = () => {
      const body = [
        'Guardentra vendor questionnaire: instructions',
        '',
        `Vendor: ${assessment.vendorName || 'Vendor'}`,
        `Questions: ${questions.length}`,
        `Due: ${dueLabel}`,
        '',
        '1. Click Start Questionnaire and answer Yes / No / Partially / N/A.',
        uploadsOn
          ? '2. Add optional context and upload evidence (PDF, DOCX, XLSX, PNG, JPG).'
          : '2. Add context in the comment box. File uploads are not available yet, so describe your evidence there.',
        '3. Your answers are saved as you go. You can leave and come back with the same link.',
        '4. Explain each "No" or "Partially" answer in the comment box.',
        '5. Submit when all required questions are complete.',
      ].join('\n');
      const blob = new Blob([body], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'guardentra-assessment-instructions.txt';
      a.click();
      URL.revokeObjectURL(url);
    };
    return (
      <PortalPage branding={branding}>
        <div className="mx-auto grid w-full max-w-5xl gap-10 lg:grid-cols-[1.15fr_1fr] lg:items-center lg:gap-14">
          <div className="min-w-0">
            <h1 className="break-words font-display text-4xl font-bold leading-[1.05] tracking-tight text-white sm:text-5xl">
              {assessment.vendorName || 'Vendor'} <span className={PORTAL_GRADIENT_TEXT}>questionnaire</span>
            </h1>
            <p className="mt-5 break-words text-lg text-slate-300">
              {branding.requesterOrgName} asks you to answer {questions.length} security{' '}
              {questions.length === 1 ? 'question' : 'questions'}.
            </p>
            <ul className="mt-6 space-y-3 text-sm text-slate-200">
              <li className="flex items-center gap-3">
                <Clock className="h-5 w-5 shrink-0 text-blue-300" aria-hidden="true" />
                <span>Due: <strong className="font-semibold text-white">{dueLabel}</strong></span>
              </li>
              <li className="flex items-center gap-3">
                <Save className="h-5 w-5 shrink-0 text-cyan-300" aria-hidden="true" />
                Answers save as you go. Come back any time with the same link.
              </li>
              <li className="flex items-center gap-3">
                <FileText className="h-5 w-5 shrink-0 text-teal-300" aria-hidden="true" />
                {uploadsOn
                  ? 'You can add documents to each answer.'
                  : 'Describe your evidence in the comment box for each answer.'}
              </li>
              <li className="flex items-center gap-3">
                <Lock className="h-5 w-5 shrink-0 text-emerald-300" aria-hidden="true" />
                Answers are encrypted in transit.
              </li>
            </ul>
            <div className="mt-8 flex flex-col gap-3 sm:flex-row">
              <Button className="h-12 px-6 text-base font-semibold" onClick={() => setStarted(true)}>
                Start Questionnaire
                <ArrowRight className="ml-2 h-5 w-5" aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="outline"
                className="h-12 border-white/20 bg-transparent px-6 text-base text-slate-100 hover:bg-white/5"
                onClick={downloadInstructions}
              >
                <Download className="mr-2 h-4 w-4" aria-hidden="true" />
                Download instructions
              </Button>
            </div>
          </div>

          <section
            className="relative overflow-hidden rounded-2xl border border-white/10 bg-card/80 p-5 sm:p-6"
            data-testid="portal-sections-overview"
            aria-labelledby="portal-topics-heading"
          >
            <span className={cn('absolute inset-x-0 top-0 h-1', PORTAL_GRADIENT_BAR)} aria-hidden="true" />
            <h2 id="portal-topics-heading" className="font-display text-lg font-bold text-white">
              {topics.length === 1 ? '1 topic' : `${topics.length} topics`}
            </h2>
            <ul className="mt-3 divide-y divide-white/5">
              {topics.map((cat) => (
                <li key={cat} className="flex items-center gap-3 py-3 last:pb-0">
                  <PortalTopicIcon category={cat} />
                  <span className="min-w-0 flex-1 font-medium text-slate-100">{cat}</span>
                  <span className="shrink-0 text-sm tabular-nums text-slate-400">
                    {catStats[cat].answered > 0
                      ? `${catStats[cat].answered} of ${catStats[cat].total} answered`
                      : `${catStats[cat].total} ${catStats[cat].total === 1 ? 'question' : 'questions'}`}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </PortalPage>
    );
  }

  // Position in the order the vendor actually walks the questionnaire (category by
  // category, per QUESTION_CATEGORIES), not the raw stored array order. New assessments
  // are already built in this order, but ones created before that fix have the
  // rich-answer-type questions grouped at the end, which made this counter jump
  // (…14, then 49). Ordering here keeps those existing assessments correct too.
  const orderedQuestions = orderPortalQuestions(questions);
  const reviewSummary = portalReviewSummary(orderedQuestions, progressAnswers);
  const reviewMissing = missingRequiredCount(reviewSummary);
  const reviewUnexplained = explanationsStillNeeded(orderedQuestions, progressAnswers, comments, evidence, gapExempt);
  const questionsLeft = orderedQuestions.filter((q) => !isAnswered(progressAnswers[q.id])).length;
  // The control that was pressed leaves the page with its view, so focus moves to
  // the new view's heading for keyboard and screen-reader users.
  const focusAfterRender = (id: string) => {
    window.requestAnimationFrame(() => document.getElementById(id)?.focus());
  };
  const goToQuestion = (q: PortalQuestion) => {
    setActiveCategory(q.category);
    setQuestionIndex(Math.max(0, questions.filter((x) => x.category === q.category).findIndex((x) => x.id === q.id)));
    setReviewStep(false);
    setUploadError('');
    focusAfterRender('portal-question');
  };
  const openReviewStep = () => {
    setReviewStep(true);
    setUploadError('');
    // The list about to be shown holds everything taken in so far; anything a
    // check still brings marks itself as unseen again.
    unseenFromElsewhere.current = false;
    void refreshSharedDraft();
    // No save here: answers are saved as they change, and a waiting save still goes out.
    focusAfterRender('portal-review-heading');
  };
  const attestationReady = attestationsComplete(attestations) && Boolean(attestedByName.trim());
  // Sent back by the reviewer ("remediate"): the vendor sees why the form is open again.
  const correctionsAsked = assessment.decisionOutcome === 'remediate' && assessment.portalOpen === true;
  const correctionsDay =
    typeof assessment.remediationDueAt === 'string' ? assessment.remediationDueAt.slice(0, 10) : '';
  const correctionsDue = /^\d{4}-\d{2}-\d{2}$/.test(correctionsDay) ? formatDueDay(correctionsDay) : '';
  const keepAndShareOn = isFeatureEnabled('portalKeepAndShare');
  const colleagueLink = buildColleagueLink(window.location, reviewStep ? undefined : currentQuestion?.id);
  const globalIndex = orderedQuestions.findIndex((q) => q.id === currentQuestion?.id);
  // On a phone these two tools come after the question, so the question is what
  // the vendor sees first; on a wide screen they stay above it.
  const keepAndShare = keepAndShareOn ? (
    <PortalKeepAndShare
      colleagueLink={colleagueLink}
      mailtoHref={buildColleagueMailto({
        link: colleagueLink,
        requesterOrgName: branding.requesterOrgName,
        questionText: reviewStep ? undefined : currentQuestion?.question,
      })}
      questionLabel={
        reviewStep || !currentQuestion ? 'the place you left off' : `question ${Math.max(1, globalIndex + 1)}`
      }
      onDownloadCopy={downloadAnswersCopy}
    />
  ) : null;

  return (
    <div className="relative min-h-screen bg-background text-slate-100">
      <PortalGlow />
      <header className="sticky top-0 z-40 border-b border-white/5 bg-background/90 backdrop-blur-xl">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3">
          <div className="min-w-0">
            <PortalBrandMark
              branding={branding}
              subtitle={
                reviewStep
                  ? `${assessment.vendorName || 'Vendor'} · Review and submit`
                  : `${assessment.vendorName || 'Vendor'} · Q${Math.max(1, globalIndex + 1)} of ${questions.length}`
              }
            />
          </div>
          <div className="flex items-center gap-4">
            <div className="hidden w-40 shrink-0 sm:block lg:w-56">
              <div className="mb-1 flex justify-between text-xs font-medium text-slate-400">
                <span id="portal-progress-label">Progress</span>
                <span>{progress}%</span>
              </div>
              <div
                className="h-1.5 overflow-hidden rounded-full bg-white/10"
                role="progressbar"
                aria-labelledby="portal-progress-label"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progress}
              >
                <div className={cn('h-full transition-all', PORTAL_GRADIENT_BAR)} style={{ width: `${progress}%` }} />
              </div>
            </div>
            <span
              className={cn(
                'flex min-h-10 w-24 shrink-0 items-center justify-end text-right text-xs tabular-nums sm:h-10 sm:w-52',
                saveState === 'error' ? 'text-rose-300' : 'text-slate-400'
              )}
              aria-live="polite"
            >
              {saveState === 'saving' && showSavingLabel && 'Saving…'}
              {saveState === 'saved' && 'Saved'}
              {saveState === 'error' && 'Save failed — retrying on next change'}
              {(saveState === 'idle' || (saveState === 'saving' && !showSavingLabel)) && (
                <span className="inline-flex items-center gap-1">
                  <Save className="h-3 w-3" aria-hidden="true" />
                  Autosaved
                </span>
              )}
            </span>
          </div>
        </div>
        {/* Phones have no room for the labelled progress bar above; this line shows the same value. */}
        <div className="h-0.5 bg-white/10 sm:hidden" aria-hidden="true" data-testid="portal-phone-progress">
          <div className={cn('h-full transition-all', PORTAL_GRADIENT_BAR)} style={{ width: `${progress}%` }} />
        </div>
      </header>

      <div className="relative mx-auto grid max-w-6xl gap-4 p-4 sm:gap-6 lg:grid-cols-[260px_minmax(0,1fr)] lg:py-8">
        <aside
          ref={topicStripRef}
          // "relative" keeps the screen-reader-only status text inside this scrolling
          // row; without it that text widened the whole page on a phone.
          className="h-fit min-w-0 space-y-1 rounded-2xl border border-white/10 bg-card/80 p-3 lg:sticky lg:top-24 max-lg:relative max-lg:flex max-lg:gap-2 max-lg:space-y-0 max-lg:overflow-x-auto"
          aria-label="Question topics"
        >
          <p className="px-2 pb-2 text-xs font-semibold text-slate-400 max-lg:sr-only">Topics</p>
          {QUESTION_CATEGORIES.map((cat) => {
            const stats = catStats[cat];
            if (!stats.total) return null;
            const needsNote = reviewUnexplained.some((q) => q.category === cat);
            const done = stats.answered === stats.total && !needsNote;
            const inProgress = stats.answered > 0 && !done;
            return (
              <button
                key={cat}
                type="button"
                onClick={() => {
                  setActiveCategory(cat);
                  setQuestionIndex(0);
                  setReviewStep(false);
                }}
                aria-current={!reviewStep && activeCategory === cat ? 'true' : undefined}
                className={cn(
                  'flex min-h-11 w-full items-center gap-3 rounded-lg border px-3 py-2 text-left text-sm max-lg:w-auto max-lg:shrink-0 max-lg:whitespace-nowrap',
                  !reviewStep && activeCategory === cat
                    ? 'border-primary/50 bg-primary/20 text-white'
                    : 'border-transparent text-slate-300 hover:bg-white/5'
                )}
              >
                {done ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
                ) : inProgress ? (
                  <Clock className="h-4 w-4 shrink-0 text-sky-400" aria-hidden="true" />
                ) : (
                  <Circle className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
                )}
                <span className="min-w-0 flex-1 leading-snug max-lg:flex-none">
                  {cat}
                  <span
                    className={cn('ml-1.5 text-xs tabular-nums lg:hidden', needsNote ? 'text-amber-200' : 'text-slate-400')}
                    aria-hidden="true"
                  >
                    {stats.answered}/{stats.total}
                    {needsNote && ' · explain'}
                  </span>
                  <span
                    className={cn(
                      'block text-xs font-medium max-lg:sr-only',
                      done ? 'text-emerald-300' : inProgress ? 'text-sky-300' : 'text-slate-400'
                    )}
                  >
                    {done ? 'Complete' : needsNote && stats.answered === stats.total ? 'Explanation needed' : inProgress ? 'In progress' : 'Not started'}
                    <span className="tabular-nums"> · {stats.answered} of {stats.total}</span>
                  </span>
                </span>
              </button>
            );
          })}
          {questions.length > 0 && (
          <button
            type="button"
            data-testid="portal-review-step-link"
            onClick={openReviewStep}
            aria-current={reviewStep ? 'true' : undefined}
            className={cn(
              'flex min-h-11 w-full items-center gap-3 rounded-lg border px-3 py-2 text-left text-sm font-medium max-lg:w-auto max-lg:shrink-0 max-lg:whitespace-nowrap',
              reviewStep ? 'border-primary/50 bg-primary/20 text-white' : 'border-transparent text-slate-200 hover:bg-white/5'
            )}
          >
            <Send className="h-4 w-4 shrink-0 text-primary-text" aria-hidden="true" />
            Review and submit
          </button>
          )}
        </aside>

        <main className="min-w-0 space-y-4">
          {correctionsAsked && (
            <div
              className="flex items-start gap-3 rounded-2xl border border-amber-400/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-100"
              data-testid="portal-corrections-asked"
            >
              <RotateCcw className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" aria-hidden="true" />
              <p className="min-w-0 break-words">
                <strong className="font-semibold text-white">{branding.requesterOrgName} asked for corrections.</strong>{' '}
                Change your answers, then submit again{correctionsDue ? ` by ${correctionsDue}` : ''}.
              </p>
            </div>
          )}
          {changedElsewhere.length > 0 && (
            <div
              className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-primary/30 bg-primary/5 px-4 py-3 text-sm text-slate-200"
              role="status"
              data-testid="portal-answers-from-elsewhere"
            >
              <div className="min-w-0 flex-1">
                <p>
                  {changedElsewhere.length === 1
                    ? '1 question was updated from another browser, for example by a colleague:'
                    : `${changedElsewhere.length} questions were updated from another browser, for example by a colleague:`}
                </p>
                <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto">
                  {orderedQuestions
                    .filter((q) => changedElsewhere.includes(q.id))
                    .map((q) => (
                      <li key={q.id}>
                        <button
                          type="button"
                          className="py-1 text-left text-sm text-primary-text underline-offset-2 hover:underline"
                          onClick={() => goToQuestion(q)}
                        >
                          <span className="sr-only">Check: </span>
                          {q.question}
                        </button>
                      </li>
                    ))}
                </ul>
              </div>
              <button
                type="button"
                className="min-h-[44px] rounded-lg border border-white/10 px-3 text-sm font-medium text-slate-200 hover:bg-white/5"
                onClick={() => {
                  setChangedElsewhere([]);
                  unseenFromElsewhere.current = false;
                }}
              >
                OK
              </button>
            </div>
          )}
          {!narrowScreen && keepAndShare}
          {reviewStep && (
            <div className="rounded-2xl border border-white/10 bg-card/90 p-4 sm:p-8" data-testid="portal-review-step">
              <h2 id="portal-review-heading" tabIndex={-1} className="font-display text-2xl font-bold text-white outline-none">
                Review and submit
              </h2>
              <p className="mt-1 text-sm text-slate-300" data-testid="portal-review-status">
                {reviewMissing > 0
                  ? `${reviewMissing} required ${reviewMissing === 1 ? 'question still needs' : 'questions still need'} an answer before you can submit.`
                  : reviewUnexplained.length > 0
                    ? `Every required question has an answer. ${reviewUnexplained.length} "No" or "Partially" ${reviewUnexplained.length === 1 ? 'answer still needs' : 'answers still need'} a short explanation before you can submit.`
                    : 'Every required question has an answer. Confirm the two statements below and submit.'}
              </p>
              <ul className="mt-4 divide-y divide-white/5 rounded-lg border border-white/5">
                {reviewSummary.map((row) => (
                  <li key={row.category} className="p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="flex items-center gap-2 text-sm font-medium text-white">
                        {row.missing.length === 0 && !reviewUnexplained.some((q) => q.category === row.category) ? (
                          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
                        ) : (
                          <Circle className="h-4 w-4 shrink-0 text-amber-300" aria-hidden="true" />
                        )}
                        {row.category}
                      </span>
                      <span className="text-xs tabular-nums text-slate-300">
                        {row.answered} of {row.total} answered
                      </span>
                    </div>
                    {row.missing.length > 0 && (
                      <ul className="mt-2 space-y-1 pl-6">
                        {row.missing.map((q) => (
                          <li key={q.id}>
                            <button
                              type="button"
                              className="py-1 text-left text-sm text-primary-text underline-offset-2 hover:underline"
                              onClick={() => goToQuestion(q as PortalQuestion)}
                            >
                              <span className="sr-only">Answer: </span>
                              {q.question}
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                    {reviewUnexplained.some((q) => q.category === row.category) && (
                      <div className="mt-2 pl-6" data-testid="portal-review-unexplained">
                        <p className="text-xs font-medium text-amber-200">Needs a short explanation</p>
                        <ul className="mt-1 space-y-1">
                          {reviewUnexplained
                            .filter((q) => q.category === row.category)
                            .map((q) => (
                              <li key={q.id}>
                                <button
                                  type="button"
                                  className="py-1 text-left text-sm text-primary-text underline-offset-2 hover:underline"
                                  onClick={() => goToQuestion(q)}
                                >
                                  <span className="sr-only">Explain: </span>
                                  {q.question}
                                </button>
                              </li>
                            ))}
                        </ul>
                      </div>
                    )}
                  </li>
                ))}
              </ul>

              <div className="mt-6 space-y-4 rounded-xl border border-primary/30 bg-primary/5 p-4 sm:p-5">
                <p className="font-semibold text-white">Confirm before you submit</p>
                <label className="flex cursor-pointer items-start gap-3 text-sm text-slate-200">
                  <input
                    type="checkbox"
                    className="mt-0.5 h-5 w-5 shrink-0 accent-blue-500"
                    checked={attestations.accuracy}
                    disabled={isSubmitting}
                    onChange={(e) => setAttestations((a) => ({ ...a, accuracy: e.target.checked }))}
                  />
                  I attest that the answers and evidence provided are accurate to the best of my knowledge.
                </label>
                <label className="flex cursor-pointer items-start gap-3 text-sm text-slate-200">
                  <input
                    type="checkbox"
                    className="mt-0.5 h-5 w-5 shrink-0 accent-blue-500"
                    checked={attestations.authority}
                    disabled={isSubmitting}
                    onChange={(e) => setAttestations((a) => ({ ...a, authority: e.target.checked }))}
                  />
                  I attest that I am authorized to respond on behalf of this vendor.
                </label>
                <label className="block text-sm text-slate-300">
                  Full name
                  <input
                    value={attestedByName}
                    disabled={isSubmitting}
                    onChange={(e) => setAttestedByName(e.target.value)}
                    autoComplete="name"
                    className="mt-1 w-full rounded-lg border border-input bg-background/60 px-3 py-2.5 text-base text-white sm:text-sm placeholder:text-slate-400"
                    placeholder="Your name"
                  />
                </label>
              </div>

              {uploadError && (
                <p className="mt-6 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-sm text-rose-100" role="alert">
                  {uploadError}
                </p>
              )}
              {(!attestationReady || reviewMissing > 0 || reviewUnexplained.length > 0) && (
                <p className="mt-4 text-xs text-slate-400" id="portal-submit-hint">
                  {reviewMissing > 0
                    ? 'To submit, answer the open questions listed above, tick both attestations and enter your full name.'
                    : reviewUnexplained.length > 0
                      ? 'To submit, add the explanations listed above, tick both attestations and enter your full name.'
                      : 'To submit, tick both attestations and enter your full name.'}
                </p>
              )}
              <div className="mt-8 flex flex-wrap items-center justify-between gap-3 border-t border-white/5 pt-4">
                <Button
                  variant="outline"
                  className="h-11 border-white/20 bg-transparent text-slate-100 hover:bg-white/5"
                  onClick={() => {
                    const open = firstUnansweredRequired(orderedQuestions, progressAnswers);
                    const target = open || orderedQuestions[orderedQuestions.length - 1];
                    if (target) goToQuestion(target);
                  }}
                >
                  Back to questions
                </Button>
                <Button
                  className="h-11 bg-emerald-700 px-6 text-white hover:bg-emerald-600 max-sm:flex-1"
                  aria-describedby={!attestationReady || reviewMissing > 0 || reviewUnexplained.length > 0 ? 'portal-submit-hint' : undefined}
                  disabled={isSubmitting || !attestationReady || reviewMissing > 0 || reviewUnexplained.length > 0 || questions.length === 0}
                  onClick={() => void handleSubmit()}
                >
                  {isSubmitting ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  ) : (
                    <Send className="mr-2 h-4 w-4" />
                  )}
                  Submit
                </Button>
              </div>
            </div>
          )}
          {!reviewStep && currentQuestion && (
            <div className="rounded-2xl border border-white/10 bg-card/90 p-4 sm:p-8">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <p className="flex items-center gap-3 text-sm font-medium text-slate-300">
                  <PortalTopicIcon category={currentQuestion.category} />
                  {currentQuestion.category}
                </p>
                <p className="text-sm font-medium tabular-nums text-slate-200">
                  Question {Math.max(1, globalIndex + 1)} of {questions.length}
                  <span className="text-slate-400" data-testid="portal-questions-left">
                    {' · '}
                    {questionsLeft === 0 ? 'all answered' : `${questionsLeft} left`}
                  </span>
                </p>
              </div>
              <h2 id="portal-question" tabIndex={-1} className="outline-none font-display text-xl font-bold leading-snug text-white sm:text-2xl">{currentQuestion.question}</h2>
              {whyWeAsk(currentQuestion.controlKey) && (
                <p className="mt-2 text-sm leading-relaxed text-slate-400" data-testid="portal-why-we-ask">
                  <span className="font-medium text-slate-300">Why we ask: </span>
                  {whyWeAsk(currentQuestion.controlKey)}
                </p>
              )}

              <div className="mt-6 grid gap-3 sm:grid-cols-2" role="group" aria-labelledby="portal-question">
                {currentQuestion.options.map((option) => {
                  const isMulti = currentQuestion.type === 'multiple_choice';
                  const currentValue = answers[currentQuestion.id];
                  const selected = isMulti
                    ? Array.isArray(currentValue) && currentValue.includes(option)
                    : currentValue === option;
                  return (
                    <button
                      key={option}
                      type="button"
                      onClick={() =>
                        isMulti
                          ? toggleMultiChoice(currentQuestion.id, option)
                          : setAnswer(currentQuestion.id, option)
                      }
                      aria-pressed={selected}
                      className={cn(
                        'flex min-h-[56px] items-center gap-3 rounded-xl border px-4 py-3 text-left text-base font-medium transition',
                        selected
                          ? 'border-primary bg-primary/25 text-white'
                          : 'border-white/15 bg-background/50 text-slate-200 hover:border-white/30 hover:bg-white/5'
                      )}
                    >
                      {isMulti ? (
                        selected ? (
                          <CheckSquare className="h-5 w-5 shrink-0 text-primary-text" aria-hidden="true" />
                        ) : (
                          <Square className="h-5 w-5 shrink-0 text-slate-400" aria-hidden="true" />
                        )
                      ) : (
                        <span
                          className={cn(
                            'flex h-5 w-5 shrink-0 items-center justify-center rounded-full border',
                            selected ? 'border-transparent bg-primary text-white' : 'border-slate-500',
                          )}
                          aria-hidden="true"
                        >
                          {selected && <Check className="h-3.5 w-3.5" />}
                        </span>
                      )}
                      {option}
                    </button>
                  );
                })}
              </div>

              {(() => {
                const suggestion = suggestionForQuestion(currentQuestion, answers[currentQuestion.id], previousAnswers);
                if (!suggestion) return null;
                return (
                  <PreviousAnswerHint
                    suggestion={suggestion}
                    dateLabel={previousAnswersDateLabel(previousAnswers.sourceSubmittedAt)}
                    requesterName={branding.requesterOrgName === 'Requesting organization' ? undefined : branding.requesterOrgName}
                    onUse={() => applyPreviousAnswer(currentQuestion.id, suggestion)}
                  />
                );
              })()}

              {(() => {
                const gapAnswer = answerNeedsExplanation(currentQuestion, progressAnswers[currentQuestion.id]);
                const explanationRequired = gapAnswer && !gapExempt.has(currentQuestion.id);
                const explanationOpen = reviewUnexplained.some((q) => q.id === currentQuestion.id);
                return (
                  <div className="mt-6">
                    <label htmlFor="portal-comment" className="text-sm font-medium text-slate-300">
                      {explanationRequired
                        ? 'Explain this answer (required)'
                        : 'Add context for your response (optional)'}
                    </label>
                    {gapAnswer && (
                      <p
                        id="portal-comment-hint"
                        className={cn('mt-1 text-xs', explanationOpen ? 'text-amber-200' : 'text-slate-400')}
                        data-testid="portal-comment-hint"
                      >
                        {uploadsOn
                          ? 'Say what is in place today, or what is planned and by when. A file below counts as well. The reviewer reads this next to your answer.'
                          : 'Say what is in place today, or what is planned and by when. The reviewer reads this next to your answer.'}
                      </p>
                    )}
                    <textarea
                      id="portal-comment"
                      className={cn(
                        'mt-2 w-full rounded-xl border bg-background/60 px-4 py-3 text-base sm:text-sm text-white placeholder:text-slate-400',
                        explanationOpen ? 'border-amber-400/60' : 'border-input'
                      )}
                      rows={3}
                      value={comments[currentQuestion.id] || ''}
                      onChange={(e) => setComment(currentQuestion.id, e.target.value)}
                      maxLength={2000}
                      aria-required={explanationRequired || undefined}
                      aria-invalid={explanationOpen || undefined}
                      aria-describedby={gapAnswer ? 'portal-comment-hint' : undefined}
                      placeholder={
                        gapAnswer
                          ? 'What is in place today, what is missing, and what is planned…'
                          : 'Anything the reviewer should know about this answer…'
                      }
                    />
                  </div>
                );
              })()}

              <div className="mt-6">
                <p className="text-sm font-medium text-slate-300">Supporting evidence (optional)</p>
                {uploadsOn ? (
                  <>
                <p className="text-xs text-slate-400">
                  PDF, DOCX, XLSX, PNG or JPG, under 25 MB each. Every file is checked for viruses before the reviewer can open it.
                </p>
                {aiFileReading ? <PortalAiFileNotice requesterOrgName={branding.requesterOrgName} /> : null}
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  className="hidden"
                  accept=".pdf,.doc,.docx,.xls,.xlsx,.png,.jpg,.jpeg"
                  onChange={(e) => {
                    const picked = Array.from(e.target.files || []);
                    e.target.value = '';
                    void handleFiles(picked);
                  }}
                />
                <div
                  data-testid="portal-upload-drop"
                  onDragOver={(e) => {
                    if (!Array.from(e.dataTransfer?.types || []).includes('Files')) return;
                    e.preventDefault();
                    if (!uploading) setDragOver(true);
                  }}
                  onDragLeave={(e) => {
                    // Moving onto the icon or text inside the box is not leaving it.
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragOver(false);
                    void handleFiles(e.dataTransfer?.files);
                  }}
                >
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => fileInputRef.current?.click()}
                  className={cn(
                    'mt-2 flex w-full flex-col items-center justify-center gap-2 rounded-xl border border-dashed bg-black/20 px-4 py-8 text-sm text-slate-400 hover:border-primary/40 hover:bg-white/5',
                    dragOver ? 'border-primary bg-white/5 text-slate-200' : 'border-white/15',
                  )}
                >
                  {uploading ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" /> : <Upload className="h-5 w-5 text-primary-text" aria-hidden="true" />}
                  {uploading ? 'Uploading…' : dragOver ? 'Drop to upload' : 'Choose files, or drag them here'}
                </button>
                </div>
                  </>
                ) : (
                  <p
                    className="mt-2 rounded-xl border border-white/10 bg-black/20 px-4 py-3 text-sm text-slate-300"
                    data-testid="portal-uploads-off"
                  >
                    {UPLOADS_OFF_NOTICE}
                  </p>
                )}
                <PortalEvidenceFiles
                  files={evidence[currentQuestion.id] || []}
                  stateOf={(f) => portalEvidenceDisplayState(f.storagePath, trustMap, trustHints[f.storagePath])}
                  canRemove={uploadsOn}
                  onOpen={(f) => {
                    if (!assessmentId || !f.storagePath) return;
                    void fetchPortalEvidenceDownloadUrl({ assessmentId, storagePath: f.storagePath })
                      .then((url) => {
                        window.open(url, '_blank', 'noopener,noreferrer');
                      })
                      .catch((err: Error) => {
                        setUploadError(err.message || 'Evidence download was not authorized.');
                      });
                  }}
                  onRemove={(f) => {
                    const list = (evidenceRef.current[currentQuestion.id] || []).filter((x) => x.storagePath !== f.storagePath);
                    const next = { ...evidenceRef.current, [currentQuestion.id]: list };
                    evidenceRef.current = next;
                    setEvidence(next);
                    scheduleSave();
                  }}
                />
                {(uploadsOn || (evidence[currentQuestion.id] || []).length > 0) && (
                <button
                  type="button"
                  disabled={proposing || !(evidence[currentQuestion.id] || []).length}
                  onClick={() => void proposeFromEvidence()}
                  className="mt-3 text-xs font-medium text-primary-text hover:underline disabled:text-slate-500 disabled:no-underline"
                >
                  {proposing ? 'Suggesting from evidence…' : 'AI suggestion from uploaded evidence'}
                </button>
                )}
                {proposals[currentQuestion.id]?.status === 'proposed' && (
                  <div className="mt-3 rounded-lg border border-sky-500/30 bg-sky-500/10 p-3 text-xs text-sky-100" role="status">
                    <p className="font-medium">AI suggestion (not counted until confirmed)</p>
                    <p className="mt-1">
                      Answer: <span className="text-white">{String(proposals[currentQuestion.id].proposedAnswer)}</span>
                    </p>
                    {proposals[currentQuestion.id].citation && (
                      <p className="mt-1 text-sky-200">{proposals[currentQuestion.id].citation}</p>
                    )}
                    <div className="mt-2 flex flex-wrap gap-2">
                      <Button
                        type="button"
                        size="sm"
                        className="h-8 bg-emerald-600 text-white"
                        onClick={() => confirmProposal('accepted')}
                      >
                        Accept
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-8 border-white/10"
                        onClick={() => confirmProposal('rejected')}
                      >
                        Reject
                      </Button>
                    </div>
                  </div>
                )}
              </div>

              {uploadError && (
                <p className="mt-6 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-sm text-rose-100" role="alert">
                  {uploadError}
                </p>
              )}
              <div className="mt-8 flex flex-wrap items-center justify-between gap-3 border-t border-white/5 pt-4">
                <Button
                  variant="outline"
                  className="h-11 border-white/20 bg-transparent text-slate-100 hover:bg-white/5"
                  disabled={questionIndex === 0 && QUESTION_CATEGORIES.indexOf(activeCategory as any) <= 0}
                  onClick={() => {
                    if (questionIndex > 0) setQuestionIndex(questionIndex - 1);
                    else {
                      const catIdx = QUESTION_CATEGORIES.indexOf(activeCategory as any);
                      for (let i = catIdx - 1; i >= 0; i--) {
                        if (questions.some((q) => q.category === QUESTION_CATEGORIES[i])) {
                          setActiveCategory(QUESTION_CATEGORIES[i]);
                          const len = questions.filter((q) => q.category === QUESTION_CATEGORIES[i]).length;
                          setQuestionIndex(Math.max(0, len - 1));
                          break;
                        }
                      }
                    }
                  }}
                >
                  <ArrowLeft className="mr-2 h-4 w-4" aria-hidden="true" />
                  Previous
                </Button>
                <div className="flex gap-2 max-sm:flex-1 max-sm:justify-end">
                  {/* Answers save by themselves, so a phone shows this button only after a save failed. */}
                  <Button
                    variant="ghost"
                    className={cn('h-11 text-slate-300', !saveFailed && 'max-sm:hidden')}
                    onClick={() => void persistDraft()}
                  >
                    Save Draft
                  </Button>
                  {globalIndex >= questions.length - 1 ? (
                    <Button className="h-11 px-5" onClick={openReviewStep}>
                      Review and submit
                    </Button>
                  ) : (
                    <Button
                      className="h-11 px-5"
                      onClick={() => {
                        if (assessment?.organizationId && assessmentId && currentQuestion) {
                          portalAudit.enqueue({
                            tenantId: assessment.organizationId,
                            eventType: 'answer.saved',
                            objectType: 'assessment',
                            objectId: assessmentId,
                            payload: { questionId: currentQuestion.id },
                          });
                        }
                        goNext();
                      }}
                    >
                      Next Question
                      <ArrowRight className="ml-2 h-4 w-4" aria-hidden="true" />
                    </Button>
                  )}
                </div>
              </div>
            </div>
          )}
          {narrowScreen && keepAndShare}
          <p className="text-center text-xs text-slate-400">
            Progress saves automatically
            {Object.keys(proposals).length > 0 && ' · Unconfirmed AI suggestions do not count as complete'}
          </p>
        </main>
      </div>
    </div>
  );
}
