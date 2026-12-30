import { deriveVendorsHeaderMode } from '../lib/vendor/vendorsHeaderMode';
import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  DEFAULT_VENDOR_LIST_VIEW,
  VENDOR_QUICK_VIEWS,
  isQuickViewActive,
  toggleQuickView,
  nextSort,
  parseVendorListView,
  sortVendorRows,
  vendorListViewToParams,
  type VendorListView,
  type VendorSortKey,
} from '../lib/vendor/vendorListView';
import { pruneSelection, setPageSelected, toggleSelected } from '../lib/vendor/vendorSelection';
import { BulkSendDialog } from '../components/vendor/BulkSendDialog';
import { toApiReply } from '../lib/vendor/bulkSend';
import { loadVendorTriage } from '../lib/vendor/vendorTriageStore';
import { Button } from '../components/ui/button';
import {
  collection,
  onSnapshot,
  query,
  where,
  doc,
  getDoc,
} from 'firebase/firestore';
import {
  Building2,
  ShieldAlert,
  CalendarClock,
  AlertTriangle,
} from 'lucide-react';
import { db } from '../firebase';
import { useAuth } from '../lib/AuthContext';
import { useWorkspace } from '../lib/partner/activeWorkspace';
import { useOutsideSummaries } from '../lib/vendor/outsideChecksClient';
import { PageBand } from '../components/spine/PageShell';
import { VendorsPageHeader, VendorsStatsGrid } from '../components/vendor/VendorsPageHeader';
import { VendorsFiltersBar } from '../components/vendor/VendorsFiltersBar';
import { VendorTable } from '../components/vendor/VendorTable';
import { deriveAssessmentStatus } from '../components/vendor/vendorsHelpers';
import { reviewDueState } from '../lib/vendor/reviewDue';

const AddVendorDialog = lazy(() =>
  import('../components/vendor/AddVendorDialog').then((m) => ({ default: m.AddVendorDialog }))
);
const OutsideChecksDialog = lazy(() =>
  import('../components/vendor/OutsideChecksDialog').then((m) => ({ default: m.OutsideChecksDialog }))
);
const EditVendorContactDialog = lazy(() =>
  import('../components/vendor/EditVendorContactDialog').then((m) => ({ default: m.EditVendorContactDialog }))
);
const InviteVendorDialog = lazy(() =>
  import('../components/vendor/InviteVendorDialog').then((m) => ({ default: m.InviteVendorDialog }))
);
const BulkImportPanel = lazy(() =>
  import('../components/vendor/BulkImportPanel').then((m) => ({ default: m.BulkImportPanel }))
);
import type { RiskLevel, Vendor } from '../lib/vendor/types';
import { RISK_LEVELS } from '../lib/vendor/constants';
import { effectiveRiskLevel } from '../lib/vendor/risk';
import { validateVendorForm } from '../lib/vendor/validators';
import { emitAuditBestEffort } from '../lib/auditClient';
import {
  downloadVendorCsvTemplate,
  findExistingDuplicates,
  parseVendorCsv,
  type ParsedBulkVendor,
  findLikelyDuplicates,
  type LikelyDuplicate,
  decodeVendorFile,
} from '../lib/vendor/csvBulk';
import { VendorSaveRefused, isPlanLimit, retryAfterSeconds, saveRowWithPatience } from '../lib/vendor/bulkImport';
import { downloadVendorRegisterReport } from '../lib/vendor/reportExport';
import { sendNotificationIntent } from '../lib/notifications';
import {
  HOSTED_VENDOR_LOAD_FAILED,
  HOSTED_VENDOR_SAVE_FAILED,
  createLocalVendor,
  isFirestoreUnavailableError,
  listLocalVendors,
  mayFallbackVendorCreateToLocal,
  shouldUseLocalPersistenceFallback,
} from '../lib/vendor/localVendorStore';
import { useOrgAssessments } from '../lib/vendor/useOrgAssessments';
import { authHeaders } from '../lib/authHeaders';
import { vendorEntitlementFromOrgData } from '../lib/plans';

export function VendorsDirectory() {
  const { user, profile } = useAuth();
  const navigate = useNavigate();
  // A partner staff member may be working in a client workspace (switched off by default).
  const workspace = useWorkspace();
  const orgId = workspace.organizationId;
  const { assessments: orgAssessments, loading: assessmentsLoading, mode: assessmentsMode } = useOrgAssessments(orgId);
  // "Review due" depends on knowing that no assessment is under way. Until the
  // assessments have loaded, or when they could not be read, nothing is marked due.
  const assessmentsKnown = !assessmentsLoading && assessmentsMode !== 'unavailable';

  const assessmentsByVendor = useMemo(() => {
    const map = new Map<string, typeof orgAssessments>();
    for (const a of orgAssessments) {
      const list = map.get(a.vendorId) || [];
      list.push(a);
      map.set(a.vendorId, list);
    }
    return map;
  }, [orgAssessments]);
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const activeVendors = useMemo(
    () => vendors.filter((vendor) => vendor.status !== 'Archived'),
    [vendors],
  );
  const [loading, setLoading] = useState(true);
  const [dataMode, setDataMode] = useState<'firestore' | 'local' | 'unavailable'>('firestore');
  const dataModeRef = useRef<'firestore' | 'local' | 'unavailable'>('firestore');
  const [dataError, setDataError] = useState('');
  // Search, filters and sort order live in the page address, so a view survives a
  // reload and can be shared as a link.
  const [searchParams, setSearchParams] = useSearchParams();
  const [view, setView] = useState<VendorListView>(() => parseVendorListView(searchParams));
  const { search, risk: riskFilter, category: categoryFilter, status: statusFilter, owner: ownerFilter, review: reviewFilter } = view;
  const setSearch = (value: string) => setView((v) => ({ ...v, search: value }));
  const setRiskFilter = (value: string) => setView((v) => ({ ...v, risk: value }));
  const setCategoryFilter = (value: string) => setView((v) => ({ ...v, category: value }));
  const setStatusFilter = (value: string) => setView((v) => ({ ...v, status: value }));
  const setOwnerFilter = (value: string) => setView((v) => ({ ...v, owner: value }));
  const onSort = (key: VendorSortKey) => setView((v) => ({ ...v, ...nextSort(v, key) }));
  useEffect(() => {
    const next = vendorListViewToParams(view).toString();
    if (next !== searchParams.toString()) setSearchParams(next, { replace: true });
    // Only the view drives the address; reading searchParams here must not re-run this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);
  const [showMoreFilters, setShowMoreFilters] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [showInvite, setShowInvite] = useState(false);
  const [inviteError, setInviteError] = useState('');
  const [inviteSaving, setInviteSaving] = useState(false);
  const [inviteBanner, setInviteBanner] = useState<{ tone: 'ok' | 'warn'; text: string } | null>(null);
  const [showBulk, setShowBulk] = useState(false);
  const [bulkRows, setBulkRows] = useState<ParsedBulkVendor[]>([]);
  const [bulkErrors, setBulkErrors] = useState<string[]>([]);
  const [bulkDupes, setBulkDupes] = useState<string[]>([]);
  const [bulkExisting, setBulkExisting] = useState<string[]>([]);
  const [bulkImporting, setBulkImporting] = useState(false);
  const [bulkMessage, setBulkMessage] = useState('');
  const [bulkFileName, setBulkFileName] = useState('');
  const [bulkSuccess, setBulkSuccess] = useState(false);
  const [bulkDragOver, setBulkDragOver] = useState(false);
  const bulkFileRef = useRef<HTMLInputElement>(null);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [menuVendorId, setMenuVendorId] = useState<string | null>(null);
  const [archivingVendorId, setArchivingVendorId] = useState<string | null>(null);
  const [contactVendor, setContactVendor] = useState<Vendor | null>(null);
  // Outside checks between reviews (#472). The server says whether they exist here;
  // never asked in the local demo or while a partner looks at a client.
  const [outsideVendor, setOutsideVendor] = useState<Vendor | null>(null);
  const outside = useOutsideSummaries(Boolean(orgId) && !workspace.acting && dataMode === 'firestore');
  const [contactSaving, setContactSaving] = useState(false);
  const [contactError, setContactError] = useState('');
  const [archiveBanner, setArchiveBanner] = useState<{ tone: 'ok' | 'err'; text: string } | null>(
    null,
  );
  const [page, setPage] = useState(1);
  // Archiving is an administrator action of the organization itself, never of partner staff.
  const canArchiveVendor = !workspace.acting && (profile?.role === 'admin' || profile?.role === 'owner');
  const pageSize = 10;
  const [planMeter, setPlanMeter] = useState<{
    planName: string;
    vendorCount: number;
    vendorCap: number;
  } | null>(null);
  const [planMeterError, setPlanMeterError] = useState<string | null>(null);
  const [planMeterOrgId, setPlanMeterOrgId] = useState<string | undefined>(orgId);
  if (planMeterOrgId !== orgId) {
    setPlanMeterOrgId(orgId);
    setPlanMeter(null);
    setPlanMeterError(null);
  }

  const refreshLocal = (id: string) => {
    if (!shouldUseLocalPersistenceFallback()) {
      setVendors([]);
      dataModeRef.current = 'unavailable';
      setDataMode('unavailable');
      setLoading(false);
      return;
    }
    setVendors(listLocalVendors(id));
    dataModeRef.current = 'local';
    setDataMode('local');
    setLoading(false);
  };

  useEffect(() => {
    // Plan and billing belong to the client; partner staff never read them.
    if (!orgId || workspace.acting) {
      setPlanMeter(null);
      setPlanMeterError(null);
      return;
    }
    let cancelled = false;
    // Keep the last reading while the count is re-read after an add or archive, so the
    // plan line does not blink. A change of workspace clears it above.
    setPlanMeterError(null);
    void getDoc(doc(db, 'organizations', orgId))
      .then((snap) => {
        if (cancelled) return;
        const data = snap.data() || {};
        const entitlement = vendorEntitlementFromOrgData(data);
        const vendorCount = typeof data.vendorCount === 'number' ? data.vendorCount : 0;
        setPlanMeter({
          planName: entitlement.name,
          vendorCount,
          vendorCap: entitlement.vendorCap,
        });
        setPlanMeterError(null);
      })
      .catch((err) => {
        console.warn('VendorsDirectory: plan meter unavailable', err);
        if (cancelled) return;
        // Do not invent subscription limits from a failed read; server rules still enforce.
        setPlanMeter(null);
        setPlanMeterError('Plan usage unavailable — vendor limits could not be loaded.');
      });
    return () => {
      cancelled = true;
    };
  }, [orgId, workspace.acting, activeVendors.length]);

  useEffect(() => {
    if (!orgId) {
      setLoading(false);
      setDataError('Your profile has no organization yet. Sign out/in or complete onboarding.');
      return;
    }

    setLoading(true);
    setDataError('');
    let settled = false;
    let unsub: (() => void) | null = null;

    const failClosed = (message: string) => {
      if (settled && dataModeRef.current === 'unavailable') return;
      settled = true;
      if (unsub) {
        unsub();
        unsub = null;
      }
      setVendors([]);
      dataModeRef.current = 'unavailable';
      setDataMode('unavailable');
      setDataError(message);
      setLoading(false);
    };

    const fallBackLocal = (message: string) => {
      if (!shouldUseLocalPersistenceFallback()) {
        failClosed(HOSTED_VENDOR_LOAD_FAILED);
        return;
      }
      if (settled && dataModeRef.current === 'local') return;
      settled = true;
      if (unsub) {
        unsub();
        unsub = null;
      }
      setDataError(message);
      refreshLocal(orgId);
    };

    // Firestore can hang without calling error when the (default) DB is missing.
    const failSafe = window.setTimeout(() => {
      if (shouldUseLocalPersistenceFallback()) {
        fallBackLocal(
          'Cloud database timed out — using local browser storage so you can still add, search, filter, and bulk-import vendors.'
        );
      } else {
        failClosed(HOSTED_VENDOR_LOAD_FAILED);
      }
    }, 3500);

    const q = query(collection(db, 'vendors'), where('organizationId', '==', orgId));
    unsub = onSnapshot(
      q,
      (snap) => {
        if (settled && dataModeRef.current === 'local') return;
        settled = true;
        window.clearTimeout(failSafe);
        const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() } as Vendor));
        rows.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
        setVendors(rows);
        dataModeRef.current = 'firestore';
        setDataMode('firestore');
        setDataError('');
        setLoading(false);
      },
      (err) => {
        console.error('Vendors listener failed:', err);
        window.clearTimeout(failSafe);
        if (!shouldUseLocalPersistenceFallback()) {
          failClosed(HOSTED_VENDOR_LOAD_FAILED);
          return;
        }
        if (isFirestoreUnavailableError(err)) {
          fallBackLocal(
            'Cloud Firestore is unavailable (database may not exist). Using local browser storage so you can still add, search, filter, and bulk-import vendors.'
          );
        } else {
          fallBackLocal(err.message || 'Failed to load vendors from Firestore. Using local storage.');
        }
      }
    );
    return () => {
      window.clearTimeout(failSafe);
      if (unsub) unsub();
    };
  }, [orgId]);

  const owners = useMemo(() => {
    const set = new Set<string>();
    activeVendors.forEach((v) => {
      if (v.ownerName?.trim()) set.add(v.ownerName.trim());
    });
    return [...set].sort();
  }, [activeVendors]);

  const filtered = useMemo(() => {
    return activeVendors.filter((v) => {
      const hay = `${v.name} ${v.category} ${v.primaryContactName || ''} ${v.primaryContactEmail || ''} ${v.ownerName || ''}`.toLowerCase();
      if (search && !hay.includes(search.toLowerCase())) return false;
      const level = effectiveRiskLevel(v);
      if (riskFilter !== 'all' && level !== riskFilter) return false;
      if (categoryFilter !== 'all' && v.category !== categoryFilter) return false;
      if (statusFilter !== 'all' && deriveAssessmentStatus(v, assessmentsByVendor.get(v.id)) !== statusFilter) {
        return false;
      }
      if (ownerFilter !== 'all' && (v.ownerName || 'Unassigned') !== ownerFilter) return false;
      if (reviewFilter === 'due' && !(assessmentsKnown && reviewDueState(v, assessmentsByVendor.get(v.id), Date.now()) === 'due')) return false;
      return true;
    });
  }, [activeVendors, search, riskFilter, categoryFilter, statusFilter, ownerFilter, reviewFilter, assessmentsByVendor, assessmentsKnown]);

  const sorted = useMemo(
    () =>
      sortVendorRows(filtered, view.sort, view.dir, {
        risk: (v) => effectiveRiskLevel(v),
        status: (v) => deriveAssessmentStatus(v, assessmentsByVendor.get(v.id)),
      }),
    [filtered, view.sort, view.dir, assessmentsByVendor],
  );

  const totalPages = Math.max(1, Math.ceil(sorted.length / pageSize));
  const pageRows = sorted.slice((page - 1) * pageSize, page * pageSize);

  // Row selection for actions on several vendors. Rows that leave the list
  // (filtered out or archived) drop out of the selection.
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    setSelectedIds((current) => pruneSelection(current, sorted.map((v) => v.id)));
  }, [sorted]);
  const [showBulkSend, setShowBulkSend] = useState(false);
  const bulkSendDeps = useMemo(
    () => ({
      createAssessment: async (body: Record<string, unknown>) =>
        toApiReply(
          await fetch('/api/org/assessment-create', {
            method: 'POST',
            headers: await authHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify(body),
          }),
        ),
      sendInvite: async (assessmentId: string) =>
        toApiReply(
          await fetch('/api/notify/mail', {
            method: 'POST',
            headers: await authHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({ intentType: 'assessment_invite', objectId: assessmentId }),
          }),
        ),
      loadTriage: (vendorId: string) => loadVendorTriage(vendorId, orgId || ''),
      wait: (seconds: number) => new Promise<void>((resolve) => window.setTimeout(resolve, seconds * 1000)),
      now: () => new Date(),
    }),
    [orgId],
  );
  const selectedVendors = useMemo(
    () => sorted.filter((v) => selectedIds.has(v.id)),
    [sorted, selectedIds],
  );

  useEffect(() => {
    setPage(1);
  }, [search, riskFilter, categoryFilter, statusFilter, ownerFilter, reviewFilter, view.sort, view.dir]);

  const kpis = useMemo(() => {
    const criticalHigh = activeVendors.filter((v) => {
      const l = effectiveRiskLevel(v);
      return l === 'Critical' || l === 'High';
    }).length;
    const due = activeVendors.filter((v) => {
      const s = deriveAssessmentStatus(v, assessmentsByVendor.get(v.id));
      return s === 'Due Soon' || s === 'Overdue';
    }).length;
    const needsAttention = activeVendors.filter((v) => {
      const s = deriveAssessmentStatus(v, assessmentsByVendor.get(v.id));
      return (
        s === 'Overdue' ||
        s === 'Due Soon' ||
        effectiveRiskLevel(v) === 'Critical' ||
        (assessmentsKnown && reviewDueState(v, assessmentsByVendor.get(v.id), Date.now()) === 'due')
      );
    }).length;
    return { total: activeVendors.length, criticalHigh, due, needsAttention };
  }, [activeVendors, assessmentsByVendor, assessmentsKnown]);

  // Clears search and filters; the chosen sort order stays.
  const clearFilters = () => setView((v) => ({ ...DEFAULT_VENDOR_LIST_VIEW, sort: v.sort, dir: v.dir }));

  const handleSaveContact = async (contact: { primaryContactName: string; primaryContactEmail: string }) => {
    if (!contactVendor || !canArchiveVendor) return;
    setContactError('');
    setContactSaving(true);
    try {
      const response = await fetch('/api/org/vendor-contact', {
        method: 'POST',
        headers: await authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ vendorId: contactVendor.id, ...contact }),
      });
      const body = (await response.json().catch(() => ({}))) as { error?: string; changed?: boolean };
      if (!response.ok) throw new Error(body.error || 'Could not change the vendor contact.');
      setArchiveBanner({
        tone: 'ok',
        text: body.changed === false
          ? `The contact for ${contactVendor.name} was already up to date.`
          : `Contact for ${contactVendor.name} changed to ${contact.primaryContactEmail}. Recorded in the activity history.`,
      });
      setContactVendor(null);
    } catch (err) {
      setContactError(err instanceof Error ? err.message : 'Could not change the vendor contact.');
    } finally {
      setContactSaving(false);
    }
  };

  const handleArchiveVendor = async (vendor: Vendor) => {
    if (!orgId || !canArchiveVendor) return;
    const confirmed = window.confirm(
      `Archive "${vendor.name}"?\n\nThis removes the vendor from the active register and frees one plan seat. Invites, mail, assessments and audit history are kept. Open assessments must be finished first.`,
    );
    if (!confirmed) return;

    setArchiveBanner(null);
    setArchivingVendorId(vendor.id);
    try {
      const response = await fetch('/api/org/vendor-archive', {
        method: 'POST',
        headers: await authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ vendorId: vendor.id }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        error?: string;
        alreadyArchived?: boolean;
      };
      if (!response.ok) {
        throw new Error(body.error || 'Could not archive vendor.');
      }
      setArchiveBanner({
        tone: 'ok',
        text: body.alreadyArchived
          ? `${vendor.name} was already archived.`
          : `${vendor.name} archived. Plan vendor count updated.`,
      });
      // Refresh plan meter from the authoritative org counter.
      const snap = await getDoc(doc(db, 'organizations', orgId));
      if (snap.exists()) {
        const data = snap.data() || {};
        const entitlement = vendorEntitlementFromOrgData(data);
        const vendorCount = typeof data.vendorCount === 'number' ? data.vendorCount : 0;
        setPlanMeter({
          planName: entitlement.name,
          vendorCount,
          vendorCap: entitlement.vendorCap,
        });
      }
    } catch (err) {
      setArchiveBanner({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Could not archive vendor.',
      });
    } finally {
      setArchivingVendorId(null);
    }
  };

  const createVendor = async (input: {
    name: string;
    category: string;
    criticality: RiskLevel;
    primaryContactName?: string;
    primaryContactEmail?: string;
    source?: 'create' | 'import';
  }): Promise<string | null> => {
    if (!orgId) throw new Error('No organization on your profile — cannot save vendors.');
    const ownerName = profile?.displayName || profile?.email || 'Unassigned';
    const eventType = input.source === 'import' ? 'vendor.imported' : 'vendor.created';

    const saveLocal = () => {
      const local = createLocalVendor(orgId, { ...input, ownerName });
      refreshLocal(orgId);
      return local.id as string;
    };

    // Demo/dev local mode only — hosted never treats browser storage as a save.
    if (dataModeRef.current === 'local') {
      if (!shouldUseLocalPersistenceFallback()) {
        throw new Error(HOSTED_VENDOR_SAVE_FAILED);
      }
      const id = saveLocal();
      void emitAuditBestEffort({
        tenantId: orgId,
        eventType,
        actorId: user?.uid || null,
        objectType: 'vendor',
        objectId: id,
        payload: { name: input.name, category: input.category, criticality: input.criticality, local: true },
      });
      return id;
    }
    if (dataModeRef.current === 'unavailable' && !shouldUseLocalPersistenceFallback()) {
      throw new Error(HOSTED_VENDOR_SAVE_FAILED);
    }

    try {
      const response = await fetch('/api/org/vendor-create', {
        method: 'POST',
        headers: await authHeaders({ 'Content-Type': 'application/json', ...workspace.headers }),
        body: JSON.stringify({
          name: input.name,
          category: input.category,
          criticality: input.criticality,
          primaryContactName: input.primaryContactName,
          primaryContactEmail: input.primaryContactEmail,
          source: input.source || 'create',
        }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        vendorId?: string;
        error?: string;
        code?: string;
      };
      if (!response.ok || !body.vendorId) {
        // Carries the status and code, so an import can wait or stop instead of failing row by row.
        throw new VendorSaveRefused(body.error || 'Could not create vendor.', {
          status: response.status,
          code: body.code,
          retryAfterSeconds: retryAfterSeconds(response.headers.get('Retry-After')),
        });
      }
      return body.vendorId;
    } catch (ex) {
      if (mayFallbackVendorCreateToLocal(ex)) {
        setDataError(
          'Cloud Firestore write failed. Switched to local browser storage for this session.'
        );
        const id = saveLocal();
        void emitAuditBestEffort({
          tenantId: orgId,
          eventType,
          actorId: user?.uid || null,
          objectType: 'vendor',
          objectId: id,
          payload: { name: input.name, category: input.category, criticality: input.criticality, local: true },
        });
        return id;
      }
      if (isFirestoreUnavailableError(ex)) {
        throw new Error(HOSTED_VENDOR_SAVE_FAILED);
      }
      throw ex;
    }
  };

  const handleAddVendor = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const input = {
      name: String(fd.get('name') || ''),
      category: String(fd.get('category') || ''),
      criticality: String(fd.get('criticality') || 'Medium') as RiskLevel,
      primaryContactName: String(fd.get('primaryContactName') || ''),
      primaryContactEmail: String(fd.get('primaryContactEmail') || ''),
    };
    const err = validateVendorForm(input);
    if (err) {
      setFormError(err);
      return;
    }
    setSaving(true);
    setFormError('');
    try {
      const id = await createVendor(input);
      setShowAdd(false);
      if (id) {
        navigate(`/assessments/triage?vendorId=${encodeURIComponent(id)}`);
      }
    } catch (ex: any) {
      setFormError(ex?.message || 'Failed to create vendor.');
    } finally {
      setSaving(false);
    }
  };

  /** Distinct from "Add One Vendor": creates the vendor, then asks the server to
   * queue the welcome email. The server commits the queue entry, the
   * vendor_invites record and the vendor.invite_queued audit intent in one
   * transaction (#167); the browser writes none of them. */
  const handleInviteVendor = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (workspace.acting) return;
    const fd = new FormData(e.currentTarget);
    const input = {
      name: String(fd.get('name') || ''),
      category: String(fd.get('category') || ''),
      criticality: 'Medium' as RiskLevel,
      primaryContactName: String(fd.get('primaryContactName') || ''),
      primaryContactEmail: String(fd.get('primaryContactEmail') || ''),
    };
    const err = validateVendorForm(input);
    if (err) {
      setInviteError(err);
      return;
    }
    if (!input.primaryContactEmail) {
      setInviteError('Contact email is required to send an invite.');
      return;
    }
    setInviteSaving(true);
    setInviteError('');
    setInviteBanner(null);
    try {
      const vendorId = await createVendor(input);
      if (!vendorId) {
        throw new Error('The vendor was not saved online, so no email was sent.');
      }

      let emailQueued = false;
      let emailQueueError = '';
      try {
        await sendNotificationIntent({
          intentType: 'vendor_welcome',
          objectId: vendorId,
        });
        emailQueued = true;
      } catch (mailEx: any) {
        emailQueueError = mailEx?.message || 'Could not send the email';
        console.warn('Invite vendor: email queue failed', mailEx);
      }

      setShowInvite(false);
      if (emailQueued) {
        setInviteBanner({
          tone: 'ok',
          text: `The welcome email to ${input.primaryContactEmail} is queued. Guardentra cannot see whether an email arrives.`,
        });
      } else {
        setInviteBanner({
          tone: 'warn',
          text: `Vendor saved, but the email to ${input.primaryContactEmail} could not be sent. Try again later or contact support${emailQueueError ? ` (${emailQueueError})` : ''}.`,
        });
      }
      if (vendorId) {
        // Invite stays on register with banner; assessment send is a separate FastTrack step.
      }
    } catch (ex: any) {
      setInviteError(ex?.message || 'Failed to invite vendor.');
    } finally {
      setInviteSaving(false);
    }
  };

  const resetBulkState = () => {
    setBulkRows([]);
    setBulkErrors([]);
    setBulkDupes([]);
    setBulkExisting([]);
    setBulkImporting(false);
    setBulkMessage('');
    setBulkFileName('');
    setBulkSuccess(false);
    setBulkDragOver(false);
    if (bulkFileRef.current) bulkFileRef.current.value = '';
  };

  const openBulkModal = () => {
    resetBulkState();
    setShowBulk(true);
  };

  const closeBulkModal = () => {
    setShowBulk(false);
    resetBulkState();
  };

  const onBulkFile = async (file: File) => {
    const looksCsv =
      /\.csv$/i.test(file.name) ||
      !file.type ||
      /csv|text\/plain|excel|spreadsheetml/i.test(file.type);
    if (!looksCsv) {
      setBulkSuccess(false);
      setBulkFileName(file.name);
      setBulkErrors(['Please upload a .csv file (Excel: File → Save As → CSV UTF-8).']);
      setBulkRows([]);
      setBulkDupes([]);
      setBulkExisting([]);
      setBulkMessage('');
      return;
    }
    const text = decodeVendorFile(new Uint8Array(await file.arrayBuffer()));
    const parsed = parseVendorCsv(text);
    setBulkFileName(file.name);
    setBulkSuccess(false);
    setBulkErrors(parsed.errors);
    setBulkDupes(parsed.duplicatesInFile);
    setBulkRows(parsed.rows);
    setBulkExisting(findExistingDuplicates(parsed.rows, activeVendors.map((v) => v.name)));
    setBulkMessage(
      parsed.rows.length
        ? ''
        : parsed.errors.length
          ? ''
          : 'No valid rows found in this CSV.'
    );
  };

  // Worked out from the rows and the list as they are now, so the warning on
  // screen and the rows the import leaves out are always the same ones.
  const bulkLikely = useMemo<LikelyDuplicate[]>(
    () => findLikelyDuplicates(bulkRows, activeVendors),
    [bulkRows, activeVendors],
  );

  const importBulkRows = async (skipExisting: boolean) => {
    if (!orgId) {
      setBulkMessage('No organization on your profile — cannot import.');
      return;
    }
    if (!bulkRows.length || bulkImporting) return;
    setBulkImporting(true);
    setBulkMessage('');
    // Exactly the rows the warning lists (fixed here: the list grows while we import).
    const duplicateRows = new Map(bulkLikely.map((d) => [d.rowIndex, d]));
    // Rows of this file that could not be saved. A later row that was only a
    // repeat of one of them is imported after all, or the vendor would be lost.
    const failedNames = new Set<string>();
    let imported = 0;
    let skipped = 0;
    const failures: string[] = [];
    const pending = [...bulkRows];
    try {
      for (const [rowIndex, row] of pending.entries()) {
        const name = row.name!.trim();
        const duplicate = duplicateRows.get(rowIndex);
        const repeatsFailedRow = duplicate?.matchIn === 'file' && failedNames.has(duplicate.matchName.toLowerCase());
        if (skipExisting && duplicate && !repeatsFailedRow) {
          skipped += 1;
          continue;
        }
        const critRaw = String(row.criticality || 'Medium');
        const criticality = (
          RISK_LEVELS.find((level) => level.toLowerCase() === critRaw.toLowerCase()) || 'Medium'
        ) as RiskLevel;
        try {
          await saveRowWithPatience(
            () =>
              createVendor({
                name,
                category: row.category!.trim(),
                criticality,
                primaryContactName: row.primaryContactName?.trim() || '',
                primaryContactEmail: row.primaryContactEmail?.trim() || '',
                source: 'import',
              }),
            {
              wait: (seconds) => new Promise((resolve) => window.setTimeout(resolve, seconds * 1000)),
              onWaiting: (seconds) =>
                setBulkMessage(
                  `Imported ${imported} of ${pending.length} so far. Guardentra adds 30 vendors a minute; continuing in ${seconds} seconds. Keep this window open.`,
                ),
            },
          );
          imported += 1;
          if (imported % 5 === 0) setBulkMessage(`Imported ${imported} of ${pending.length} so far…`);
          // Saved after all: a further repeat of the same row is a duplicate again.
          if (repeatsFailedRow && duplicate) failedNames.delete(duplicate.matchName.toLowerCase());
        } catch (rowErr: any) {
          if (isPlanLimit(rowErr)) {
            // No later row can be saved either: stop instead of asking for each one.
            const left = pending.length - rowIndex;
            failures.push(`${left} vendor(s) not imported, starting with ${name}: ${rowErr.message}`);
            break;
          }
          failures.push(`${name}: ${rowErr?.message || 'failed'}`);
          failedNames.add(name.toLowerCase());
        }
      }
      const notImported = pending.length - imported - skipped;
      const failNote = notImported > 0 ? ` ${notImported} not imported.` : '';
      const summary = `Imported ${imported} vendor(s)${skipped ? `, skipped ${skipped} possible duplicate(s)` : ''}.${failNote}`;
      setBulkMessage(summary);
      setBulkErrors(failures);
      if (imported > 0 || (skipExisting && skipped > 0 && failures.length === 0)) {
        setBulkSuccess(true);
        setBulkRows([]);
        setBulkDupes([]);
        setBulkExisting([]);
      }
    } catch (ex: any) {
      setBulkMessage(ex?.message || 'Import failed.');
      setBulkSuccess(false);
    } finally {
      setBulkImporting(false);
    }
  };

  const vendorStatCards = [
    { label: 'Total Vendors', value: loading ? '—' : kpis.total, icon: Building2, tone: 'h-5 w-5 text-white' },
    { label: 'Critical / High Risk', value: loading ? '—' : kpis.criticalHigh, icon: ShieldAlert, tone: 'h-5 w-5 text-rose-400' },
    { label: 'Assessments Due', value: loading ? '—' : kpis.due, icon: CalendarClock, tone: 'h-5 w-5 text-orange-400' },
    { label: 'Needs Attention', value: loading ? '—' : kpis.needsAttention, icon: AlertTriangle, tone: 'h-5 w-5 text-amber-400' },
  ];

  // With vendors on the list the page header is compact and the plan meter is one
  // line under the title. At the limit the full banner stays: that is the moment
  // to offer the upgrade.
  const headerMode = deriveVendorsHeaderMode({ loading, activeVendorCount: activeVendors.length, planMeter });
  const planLine =
    planMeter && headerMode.showPlanLine ? (
      <span className="text-sm" data-testid="plan-meter-line">
        <span className="font-medium text-slate-200">{planMeter.planName}</span>
        {' · '}
        {planMeter.vendorCount} / {planMeter.vendorCap} vendors on your plan
        <Link
          to="/pricing"
          className="ml-3 inline-flex min-h-6 items-center text-xs font-semibold uppercase tracking-wide text-primary-text hover:underline"
        >
          View plans
        </Link>
      </span>
    ) : undefined;

  return (
    <VendorsPageHeader
      compact={headerMode.compact}
      planLine={planLine}
      dataMode={dataMode === 'local' ? 'local' : 'firestore'}
      onOpenBulk={openBulkModal}
      onOpenAdd={() => {
        setFormError('');
        setShowAdd(true);
      }}
      // Vendor mail is not open to partner staff, so the invite button is not offered in a client workspace.
      onOpenInvite={
        workspace.acting
          ? undefined
          : () => {
              setInviteError('');
              setShowInvite(true);
            }
      }
    >
      {reviewFilter === 'due' && !assessmentsKnown && !assessmentsLoading && (
        <p
          role="status"
          data-testid="review-due-unknown"
          className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-100"
        >
          Reviews that are due cannot be shown right now because the assessments could not be loaded. A vendor is
          only marked "Review due" when it is certain that no assessment for it is under way. Reload the page to try
          again.
        </p>
      )}
      {dataError && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-100">
          <p className="font-medium text-amber-200">
            {dataMode === 'local'
              ? 'Local vendor mode'
              : dataMode === 'unavailable'
                ? 'Cloud vendors unavailable'
                : 'Vendors data warning'}
          </p>
          <p className="mt-1 text-amber-100/80">{dataError}</p>
        </div>
      )}

      {inviteBanner && (
        <div
          className={
            inviteBanner.tone === 'ok'
              ? 'rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-100'
              : 'rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-100'
          }
          role="status"
          aria-live="polite"
        >
          <div className="flex items-start justify-between gap-3">
            <p>{inviteBanner.text}</p>
            <button
              type="button"
              className="shrink-0 text-xs uppercase tracking-wide opacity-70 hover:opacity-100"
              onClick={() => setInviteBanner(null)}
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      <div className="space-y-4">
        {planMeterError && (
          <div
            data-testid="plan-meter-unavailable"
            className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-100"
            role="status"
          >
            {planMeterError}
          </div>
        )}
        {planMeter && headerMode.showPlanBanner ? (
          <div
            className={
              planMeter.vendorCount >= planMeter.vendorCap
                ? 'flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-100'
                : 'flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-white/5 px-4 py-3 text-sm text-slate-300'
            }
          >
            <p>
              <span className="font-medium text-white">{planMeter.planName}</span>
              {' · '}
              {planMeter.vendorCount} / {planMeter.vendorCap} vendors on your plan
              {planMeter.vendorCount >= planMeter.vendorCap
                ? ' — limit reached'
                : ''}
            </p>
            <Link
              to="/pricing"
              className={
                planMeter.vendorCount >= planMeter.vendorCap
                  ? 'inline-flex h-9 items-center rounded-md bg-primary px-4 text-sm font-medium text-white hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text'
                  : 'text-xs font-semibold uppercase tracking-wide text-primary-text hover:underline'
              }
            >
              {planMeter.vendorCount >= planMeter.vendorCap ? 'Upgrade plan' : 'View plans'}
            </Link>
          </div>
        ) : null}
        <VendorsStatsGrid cards={vendorStatCards} />

        <PageBand>
          <div className="custom-scrollbar flex items-center gap-2 px-4 pt-4 max-sm:overflow-x-auto max-sm:pb-1 sm:flex-wrap sm:px-6" role="group" aria-label="Quick views">
            <span className="shrink-0 text-xs font-medium uppercase tracking-wide text-slate-400 max-sm:sr-only">Quick views</span>
            {VENDOR_QUICK_VIEWS.map((quick) => {
              const active = isQuickViewActive(view, quick.filters);
              return (
                <button
                  key={quick.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setView((v) => toggleQuickView(v, quick.filters))}
                  className={
                    active
                      ? 'min-h-8 shrink-0 whitespace-nowrap rounded-full max-sm:min-h-10 border border-blue-400/60 bg-blue-500/20 px-3 text-sm font-medium text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text'
                      : 'min-h-8 shrink-0 whitespace-nowrap rounded-full max-sm:min-h-10 border border-white/10 bg-white/5 px-3 text-sm text-slate-200 hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text'
                  }
                >
                  {quick.label}
                </button>
              );
            })}
          </div>
          <VendorsFiltersBar
            search={search}
            setSearch={setSearch}
            riskFilter={riskFilter}
            setRiskFilter={setRiskFilter}
            categoryFilter={categoryFilter}
            setCategoryFilter={setCategoryFilter}
            statusFilter={statusFilter}
            setStatusFilter={setStatusFilter}
            ownerFilter={ownerFilter}
            setOwnerFilter={setOwnerFilter}
            showMoreFilters={showMoreFilters}
            setShowMoreFilters={setShowMoreFilters}
            owners={owners}
            filteredCount={filtered.length}
            totalCount={activeVendors.length}
            clearFilters={clearFilters}
            onExport={() => downloadVendorRegisterReport(sorted)}
          />

          {archiveBanner && (
            <div
              className={
                archiveBanner.tone === 'ok'
                  ? 'mb-3 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-200'
                  : 'mb-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-sm text-rose-200'
              }
              role="status"
            >
              {archiveBanner.text}
            </div>
          )}

          {selectedVendors.length > 0 && (
            <div
              className="flex flex-wrap items-center gap-3 border-b border-white/5 bg-primary/10 px-4 py-2 text-sm text-slate-100"
              role="region"
              aria-label="Selected vendors"
              data-testid="vendor-selection-bar"
            >
              <span role="status" className="font-medium">
                {selectedVendors.length} selected
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="border-white/15 text-slate-100"
                onClick={() => downloadVendorRegisterReport(selectedVendors)}
              >
                Export selected
              </Button>
              {/* Vendor mail stays with the client's own team. Offered only when the list and its assessments were read from the server. */}
              {!workspace.acting && dataMode === 'firestore' && assessmentsKnown && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="border-white/15 text-slate-100"
                  onClick={() => setShowBulkSend(true)}
                >
                  Send questionnaire
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="text-slate-300"
                onClick={() => setSelectedIds(new Set())}
              >
                Clear selection
              </Button>
            </div>
          )}
          {showBulkSend && (
            <BulkSendDialog
              vendors={selectedVendors}
              assessmentsByVendor={assessmentsByVendor}
              deps={bulkSendDeps}
              onClose={() => setShowBulkSend(false)}
              onSent={() => setSelectedIds(new Set())}
            />
          )}
          <VendorTable
            selectedIds={selectedIds}
            onToggleSelect={(id) => setSelectedIds((current) => toggleSelected(current, id))}
            onTogglePage={(ids, checked) =>
              setSelectedIds((current) => setPageSelected(current, ids, checked))
            }
            sort={view.sort}
            sortDir={view.dir}
            onSort={onSort}
            loading={loading}
            pageRows={pageRows}
            vendorsTotal={activeVendors.length}
            filteredCount={filtered.length}
            page={page}
            pageSize={pageSize}
            totalPages={totalPages}
            setPage={setPage}
            menuVendorId={menuVendorId}
            setMenuVendorId={setMenuVendorId}
            assessmentsByVendor={assessmentsByVendor}
            assessmentsKnown={assessmentsKnown}
            onNavigate={navigate}
            canArchiveVendor={canArchiveVendor && dataMode === 'firestore'}
            archivingVendorId={archivingVendorId}
            onArchiveVendor={(v) => void handleArchiveVendor(v)}
            outsideByVendor={outside.enabled ? outside.byVendor : undefined}
            onOpenOutsideChecks={outside.enabled ? setOutsideVendor : undefined}
            onEditContact={
              canArchiveVendor && dataMode === 'firestore'
                ? (v) => {
                    setContactError('');
                    setContactVendor(v);
                  }
                : undefined
            }
          />
        </PageBand>
      </div>

      {showAdd && (
        <Suspense
          fallback={
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 text-sm text-slate-300">
              Opening…
            </div>
          }
        >
          <AddVendorDialog
            formError={formError}
            saving={saving}
            onClose={() => setShowAdd(false)}
            onSubmit={handleAddVendor}
          />
        </Suspense>
      )}

      {showInvite && (
        <Suspense
          fallback={
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 text-sm text-slate-300">
              Opening…
            </div>
          }
        >
          <InviteVendorDialog
            inviteError={inviteError}
            inviteSaving={inviteSaving}
            onClose={() => setShowInvite(false)}
            onSubmit={handleInviteVendor}
          />
        </Suspense>
      )}

      {outsideVendor && outside.enabled && (
        <Suspense
          fallback={
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 text-sm text-slate-300">
              Opening…
            </div>
          }
        >
          <OutsideChecksDialog
            key={outsideVendor.id}
            vendorId={outsideVendor.id}
            vendorName={outsideVendor.name}
            onClose={() => setOutsideVendor(null)}
            onChanged={outside.refresh}
          />
        </Suspense>
      )}

      {contactVendor && (
        <Suspense
          fallback={
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 text-sm text-slate-300">
              Opening…
            </div>
          }
        >
          <EditVendorContactDialog
            key={contactVendor.id}
            vendorName={contactVendor.name}
            contactName={contactVendor.primaryContactName || ''}
            contactEmail={contactVendor.primaryContactEmail || ''}
            saving={contactSaving}
            error={contactError}
            onClose={() => setContactVendor(null)}
            onSave={(contact) => void handleSaveContact(contact)}
          />
        </Suspense>
      )}

      {showBulk && (
        <Suspense
          fallback={
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 text-sm text-slate-300">
              Opening…
            </div>
          }
        >
          <BulkImportPanel
            bulkFileRef={bulkFileRef}
            bulkFileName={bulkFileName}
            bulkRows={bulkRows}
            bulkErrors={bulkErrors}
            bulkDupes={bulkDupes}
            bulkExisting={bulkExisting}
            bulkLikely={bulkLikely}
            bulkMessage={bulkMessage}
            bulkSuccess={bulkSuccess}
            bulkImporting={bulkImporting}
            bulkDragOver={bulkDragOver}
            setBulkDragOver={setBulkDragOver}
            onBulkFile={onBulkFile}
            importBulkRows={importBulkRows}
            resetBulkState={resetBulkState}
            closeBulkModal={closeBulkModal}
            downloadVendorCsvTemplate={downloadVendorCsvTemplate}
          />
        </Suspense>
      )}
    </VendorsPageHeader>
  );
}
