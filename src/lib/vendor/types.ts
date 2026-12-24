/**
 * Vendor / TPRM domain contract (mockups 1–3).
 * All tenant documents must include organizationId.
 */

export type RiskLevel = 'Critical' | 'High' | 'Medium' | 'Low';
export type VendorStatus = 'Active' | 'Pending' | 'Terminated' | 'Archived';
export type AssessmentStatus =
  | 'Not Started'
  | 'In Progress'
  | 'Due Soon'
  | 'Overdue'
  | 'Completed'
  | 'Sent'
  // Set by VendorPortal.tsx's handleSubmit — was missing from this union even
  // though it's a real runtime value, causing a type error on any comparison
  // against it (pre-existing, first hit in Assessments.tsx before this session).
  | 'Under Review';

export type AnswerValue = 'Yes' | 'No' | 'Partially' | 'Not Applicable';

/** yesno = the standard Yes/No/Partially/N/A rail; single_choice/multiple_choice carry their own options. */
export type QuestionType = 'yesno' | 'single_choice' | 'multiple_choice';

export type FrameworkId =
  | 'nist_csf_2'
  | 'soc2'
  | 'iso27001'
  | 'hipaa'
  | 'pci_dss_4'
  | 'cis_controls'
  | 'quantum_readiness'
  | 'ai_agent_use'
  | 'custom';

/** Firestore: vendors/{vendorId} */
export interface Vendor {
  id: string;
  name: string;
  category: string;
  criticality: RiskLevel;
  status: VendorStatus;
  riskScore: number;
  organizationId: string;
  createdAt: string;
  primaryContactName?: string;
  primaryContactEmail?: string;
  ownerId?: string;
  ownerName?: string;
  nextReviewAt?: string;
  lastAssessmentAt?: string;
  updatedAt?: string;
  /** Residual risk from the latest recorded assessment decision. */
  residualRiskLevel?: RiskLevel;
  assessmentStatus?: AssessmentStatus;
  reputation?: string;
  riskTier?: string;
  trustScore?: number;
  complianceStatus?: string;
  briefing?: string;
  /** Business-impact track (Cynomi-style dual assessment). */
  impactLevel?: RiskLevel;
  impactCompletedAt?: string;
  impactCompletedBy?: string;
  impactNotes?: string;
  /** Final rating once impact + security residual are both present. */
  finalRating?: RiskLevel;
  /** Vendor-level general attachments (contracts, SOC reports, etc.). */
  attachments?: {
    fileName: string;
    contentType: string;
    sizeBytes: number;
    storagePath: string;
    downloadUrl?: string;
    uploadedAt: string;
    uploadedBy?: string;
  }[];
}

/** Firestore: assessments/{assessmentId} (also legacy vendor_assessments) */
export interface VendorAssessment {
  id: string;
  vendorId: string;
  vendorName?: string;
  organizationId: string;
  frameworks: FrameworkId[];
  /**
   * Pack pins used when the assessment was created (e.g. iso27001@2022).
   * Existing assessments keep these forever — never auto-upgrade.
   */
  frameworkPackIds?: string[];
  /** Global bank stamp at create time (see QUESTION_BANK_VERSION). */
  questionBankVersion?: string;
  status: AssessmentStatus;
  dueAt?: string;
  progressPct: number;
  questionCount?: number;
  sourceQuestionCount?: number;
  createdAt: string;
  sentAt?: string;
  completedAt?: string;
  /** Org sign-off outcome (FastTrack decision terminal). */
  decisionOutcome?: 'approved' | 'conditional' | 'remediate' | 'rejected';
  /** Server-stamped: the approval relied on a written answer for a question without files. */
  approvalBasis?: 'answers_only';
  decisionNotes?: string | null;
  decidedAt?: string;
  decidedBy?: string;
  decidedByName?: string;
  /** Structured accountability for conditional/remediate decisions. */
  remediationOwner?: string | null;
  remediationDueAt?: string | null;
  /** Reviewer-recorded residual-risk evidence at decision time. */
  residualRiskLevel?: RiskLevel;
  inviteEmail?: string;
  /** SaaS tenant brand stamped at invite (vendor portal chrome). */
  requesterOrgName?: string;
  requesterLogoUrl?: string;
  /** Legacy fields from older VendorRisk UI */
  type?: string;
  summary?: string;
  findings?: string[];
  score?: number;
}

export interface FrameworkDefinition {
  id: FrameworkId;
  name: string;
  description: string;
  questionCount: number;
}

export type QuestionCategory =
  | 'Company Profile'
  | 'Access Control'
  | 'Data Protection'
  | 'Incident Response'
  | 'Business Continuity';

export interface AssessmentQuestion {
  id: string;
  assessmentId: string;
  organizationId: string;
  category: QuestionCategory;
  text: string;
  order: number;
  frameworkIds: FrameworkId[];
  required: boolean;
  /** Durable control identity when snapshotted from the bank. */
  controlKey?: string;
}

export interface AssessmentResponse {
  id: string;
  assessmentId: string;
  questionId: string;
  organizationId: string;
  answer?: AnswerValue;
  comment?: string;
  evidenceFileIds?: string[];
  updatedAt: string;
  answeredBy?: string;
}

export interface EvidenceFile {
  id: string;
  organizationId: string;
  vendorId: string;
  assessmentId?: string;
  questionId?: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  storagePath: string;
  downloadUrl?: string;
  uploadedAt: string;
  uploadedBy?: string;
}

// evidenceStoragePath() lived here and built orgs/{orgId}/vendors/{vendorId}/evidence/…
// Removed: uploadPortalEvidence() moved to the claim-scoped portal/{assessmentId}/ path
// in 6f72829, leaving this with no callers. The Storage rule for that path is kept
// org-scoped so existing objects stay readable — see storage.rules.

export const COLLECTIONS = {
  vendors: 'vendors',
  assessments: 'assessments',
  /** Legacy collection still used in places */
  vendorAssessments: 'vendor_assessments',
  assessmentQuestions: 'assessment_questions',
  assessmentResponses: 'assessment_responses',
  evidence: 'evidence',
  vendorInvites: 'vendor_invites',
  vendorTriage: 'vendor_triage',
} as const;
