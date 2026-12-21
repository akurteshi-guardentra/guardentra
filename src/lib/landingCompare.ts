/**
 * Homepage comparison: running vendor reviews by spreadsheet and email, next to
 * the same step in Guardentra. The left column describes the manual way in general
 * terms and names no product. The right column states only what the product does
 * today; each line was checked against the live screens before it was written.
 */
export type LandingCompareRow = { id: string; step: string; manual: string; guardentra: string };

export const LANDING_COMPARE_MANUAL_LABEL = 'Spreadsheets and email';
export const LANDING_COMPARE_PRODUCT_LABEL = 'Guardentra';

export const LANDING_COMPARE: LandingCompareRow[] = [
  {
    id: 'send',
    step: 'Sending the questionnaire',
    manual: 'A spreadsheet attached to an email, rebuilt or copied for each vendor.',
    guardentra: 'A private link for each vendor to a questionnaire built from Guardentra-authored assessment packs. The vendor needs no account.',
  },
  {
    id: 'answers',
    step: 'Collecting answers',
    manual: 'Files come back by email, sometimes in several versions.',
    guardentra: 'Answers are saved as the vendor goes, and the vendor confirms and submits at the end.',
  },
  {
    id: 'track',
    step: 'Knowing where each review stands',
    manual: 'A tracking sheet someone has to keep up to date.',
    guardentra: 'Every vendor, assessment, due date and next review date in one place, with overdue questionnaires flagged on your dashboard.',
  },
  {
    id: 'review',
    step: 'Reviewing',
    manual: 'Reading every row to find the answers that matter.',
    guardentra: 'Each answer next to its question, with unanswered questions and No or Partially answers listed for the reviewer.',
  },
  {
    id: 'decide',
    step: 'Deciding',
    manual: 'A reply in an email thread.',
    guardentra: 'A reviewer records the outcome, the residual risk and any conditions. Nothing is approved automatically.',
  },
  {
    id: 'record',
    step: 'Showing your work later',
    manual: 'Searching inboxes and folders when a customer or auditor asks.',
    guardentra: 'Each decision stays with the vendor, with who decided and when, and a PDF report for each vendor review.',
  },
];
