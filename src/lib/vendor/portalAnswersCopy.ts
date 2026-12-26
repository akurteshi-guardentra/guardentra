/**
 * The vendor's own copy of their answers, as a PDF (#436 B8).
 *
 * Built in the vendor's browser from what the portal already shows them: the
 * questions, their answers, their notes and the names of their files. It holds
 * nothing from the customer's side (no review notes, flags, AI findings or
 * decision), because the portal never receives those.
 */
import { formatPacketDay, formatPacketTimestamp } from './reportExport';
import { UNANSWERED_LABEL, renderVendorReportPdf, type ReportBlock } from './vendorReportPdf';

export type AnswersCopyQuestion = {
  id: string;
  category?: string;
  question: string;
};

export type AnswersCopyInput = {
  vendorName?: string;
  requesterOrgName?: string;
  assessmentId?: string;
  /** ISO time the questionnaire was submitted; empty while it is still a draft. */
  submittedAt?: string;
  /** The questionnaire is closed, but no time of submission is on record for these answers. */
  closed?: boolean;
  dueAt?: string;
  attestedByName?: string;
  questions: AnswersCopyQuestion[];
  answers: Record<string, unknown>;
  comments: Record<string, unknown>;
  evidenceByQuestion: Record<string, unknown>;
  /** ISO time; defaults to now. Passed in by tests for a stable result. */
  generatedAt?: string;
};

export const ANSWERS_COPY_DRAFT_NOTICE =
  'NOT SUBMITTED YET. These are your answers as saved so far. They can still change until you submit the questionnaire.';

export const ANSWERS_COPY_CLOSED_NOTICE =
  'THIS QUESTIONNAIRE IS CLOSED. These are the answers saved when it was closed. No time of submission is on record for them.';

export const ANSWERS_COPY_SCOPE_NOTE =
  'This is your own copy of the answers you gave. It is not a certificate, an approval or a decision by the requesting organization.';

const clean = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

function answerText(value: unknown): string {
  if (Array.isArray(value)) {
    const parts = value.map(clean).filter(Boolean);
    return parts.length ? parts.join(', ') : UNANSWERED_LABEL;
  }
  return clean(value) || UNANSWERED_LABEL;
}

function fileNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((row) => (row && typeof row === 'object' ? clean((row as { fileName?: unknown }).fileName) : ''))
    .filter(Boolean);
}

function copyTitle(input: AnswersCopyInput): string {
  if (clean(input.submittedAt)) return 'Your questionnaire answers';
  return input.closed ? 'Your questionnaire answers (closed)' : 'Your questionnaire answers (not submitted yet)';
}

/** What the copy says. Pure: no DOM, no PDF library. */
export function buildAnswersCopyModel(input: AnswersCopyInput): ReportBlock[] {
  const generatedAt = input.generatedAt || new Date().toISOString();
  const vendorName = clean(input.vendorName) || 'Vendor';
  const requester = clean(input.requesterOrgName);
  const submitted = clean(input.submittedAt).length > 0;
  const questions = input.questions || [];
  const answered = questions.filter((q) => answerText(input.answers?.[q.id]) !== UNANSWERED_LABEL).length;

  const blocks: ReportBlock[] = [];
  blocks.push({
    kind: 'title',
    text: copyTitle(input),
    subtitle: [vendorName, requester ? `Requested by ${requester}` : '', `Saved ${formatPacketTimestamp(generatedAt)}`]
      .filter(Boolean)
      .join('  |  '),
  });
  if (!submitted) {
    blocks.push({
      kind: 'notice',
      tone: 'draft',
      text: input.closed ? ANSWERS_COPY_CLOSED_NOTICE : ANSWERS_COPY_DRAFT_NOTICE,
    });
  }

  const facts: [string, string][] = [['Your company', vendorName]];
  if (requester) facts.push(['Requested by', requester]);
  facts.push([
    'Status',
    submitted ? `Submitted ${formatPacketTimestamp(input.submittedAt)}` : input.closed ? 'Closed' : 'Not submitted yet',
  ]);
  if (submitted && clean(input.attestedByName)) facts.push(['Submitted by', clean(input.attestedByName)]);
  if (clean(input.dueAt)) facts.push(['Due', formatPacketDay(input.dueAt)]);
  facts.push(['Questions answered', `${answered} of ${questions.length}`]);
  if (clean(input.assessmentId)) facts.push(['Reference', clean(input.assessmentId)]);
  blocks.push({ kind: 'heading', text: 'Summary' });
  blocks.push({ kind: 'facts', rows: facts });

  const categories: string[] = [];
  for (const q of questions) {
    const c = clean(q.category) || 'Other';
    if (!categories.includes(c)) categories.push(c);
  }
  if (!questions.length) {
    blocks.push({ kind: 'paragraph', text: 'This questionnaire has no questions on record.' });
  }
  for (const category of categories) {
    blocks.push({ kind: 'heading', text: category });
    blocks.push({
      kind: 'table',
      columns: [
        { label: 'Question', width: 0.46 },
        { label: 'Your answer', width: 0.34 },
        { label: 'Files you attached', width: 0.2 },
      ],
      rows: questions
        .filter((q) => (clean(q.category) || 'Other') === category)
        .map((q) => {
          const note = clean(input.comments?.[q.id]);
          const files = fileNames(input.evidenceByQuestion?.[q.id]);
          return [
            clean(q.question),
            [answerText(input.answers?.[q.id]), note ? `Your note: ${note}` : ''].filter(Boolean).join('\n'),
            files.length ? files.join('\n') : '-',
          ];
        }),
      empty: 'No questions in this section.',
    });
  }
  blocks.push({ kind: 'notice', tone: 'info', text: ANSWERS_COPY_SCOPE_NOTE });
  return blocks;
}

/**
 * When the answers on this record were submitted, or undefined when the record
 * does not say. A customer can close a questionnaire the vendor never sent, and
 * `completedAt` then holds the time of that decision, not of a submission.
 */
export function submissionTimeOnRecord(record: Record<string, unknown> | null | undefined): string | undefined {
  if (!record) return undefined;
  const attested = clean((record.attestations as { attestedAt?: unknown } | undefined)?.attestedAt);
  const reopened = clean(record.correctionReopenedAt);
  // Reopened after that submission: it covered the earlier answers.
  if (attested) return reopened && Date.parse(reopened) > Date.parse(attested) ? undefined : attested;
  return record.status === 'Under Review' && !reopened ? clean(record.completedAt) || undefined : undefined;
}

/** A safe download name: letters, digits and dashes only. */
export function answersCopyFileName(requesterOrgName: string | undefined, generatedAt?: string): string {
  const slug =
    (requesterOrgName || '')
      .normalize('NFKD')
      .replace(/[^\x20-\x7e]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'questionnaire';
  const day = (generatedAt || new Date().toISOString()).slice(0, 10);
  return `my-answers-${slug}-${day}.pdf`;
}

export async function buildAnswersCopyPdf(input: AnswersCopyInput): Promise<Uint8Array> {
  const generatedAt = input.generatedAt || new Date().toISOString();
  const title = copyTitle(input);
  return renderVendorReportPdf(buildAnswersCopyModel({ ...input, generatedAt }), {
    title: `${title} - ${clean(input.vendorName) || 'Vendor'}`,
    footer: `${title}  |  ${clean(input.vendorName) || 'Vendor'}  |  ${formatPacketTimestamp(generatedAt)}`,
  });
}

/** Builds the copy and saves it as a .pdf file from the browser. */
export async function downloadAnswersCopyPdf(input: AnswersCopyInput): Promise<string> {
  const generatedAt = input.generatedAt || new Date().toISOString();
  const bytes = await buildAnswersCopyPdf({ ...input, generatedAt });
  const fileName = answersCopyFileName(input.requesterOrgName, generatedAt);
  const blob = new Blob([bytes as BlobPart], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoke after the click has been handled, or some browsers cancel the save.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return fileName;
}
