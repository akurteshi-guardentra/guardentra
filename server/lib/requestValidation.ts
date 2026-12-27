import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';

/**
 * Shared request validation (KNOWN_ISSUES 31, #436 B12).
 *
 * One place decides what a request body may look like and how a refusal is
 * worded. A route declares a schema, mounts `validateBody(schema)`, and reads
 * `req.body` knowing every field has the declared type and size. Keys the
 * schema does not name are dropped, so a handler cannot pick up a field nobody
 * checked.
 */

export const INVALID_REQUEST_CODE = 'INVALID_REQUEST';
export const INVALID_REQUEST_MESSAGE = 'The request is not valid.';

/** At most this many field problems are listed in one refusal. */
const MAX_REPORTED_ISSUES = 10;

export interface InvalidField {
  field: string;
  problem: string;
}

/**
 * Field names and plain problem texts only. The value the caller sent is never
 * echoed back, so a refusal cannot reflect caller text into a page or a log.
 */
export function invalidFields(error: z.ZodError): InvalidField[] {
  return error.issues.slice(0, MAX_REPORTED_ISSUES).map((issue) => ({
    field: issue.path.length ? issue.path.map(String).join('.') : '(body)',
    problem: problemText(issue),
  }));
}

function problemText(issue: z.core.$ZodIssue): string {
  switch (issue.code) {
    case 'too_big':
      return 'too long or too large';
    case 'too_small':
      return 'missing, too short or too small';
    case 'invalid_type':
      return 'missing or of the wrong type';
    case 'invalid_value':
      return 'not one of the allowed values';
    default:
      return 'not valid';
  }
}

export function validateBody<S extends z.ZodType>(schema: S) {
  return function validateRequestBody(req: Request, res: Response, next: NextFunction) {
    // Express leaves `req.body` undefined when no JSON body was sent.
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: INVALID_REQUEST_MESSAGE,
        code: INVALID_REQUEST_CODE,
        fields: invalidFields(parsed.error),
      });
      return;
    }
    req.body = parsed.data;
    next();
  };
}

// ---------------------------------------------------------------------------
// Building blocks
// ---------------------------------------------------------------------------

/** A name, label or title. */
export const SHORT_TEXT_MAX = 300;
/** A sentence or a paragraph typed into a form field. */
export const MEDIUM_TEXT_MAX = 4_000;
/** A free text field without a length limit on the screen that sends it. */
export const FORM_TEXT_MAX = 20_000;
/** Pasted document text. The JSON parser already stops a whole body at 100 KB. */
export const LONG_TEXT_MAX = 100_000;

/** Optional text: absent, null or a string up to `max` characters. */
export const optionalText = (max: number) => z.string().max(max).nullish();

/** A document id as Firestore and this app use them: no slashes, bounded. */
export const idText = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[^/\s]+$/);

/**
 * A 0-100 score. Absent and null are allowed, text and NaN are not. The app
 * computes scores from stored records, so a number outside the range is pulled
 * back into it instead of failing the whole request.
 */
export const optionalScore = z
  .number()
  .transform((n) => Math.min(100, Math.max(0, n)))
  .nullish();

// ---------------------------------------------------------------------------
// Request bodies of the AI routes
// ---------------------------------------------------------------------------

export const analyzeBody = z.object({
  type: optionalText(60),
  // Sent as text or as a small object, and written into the prompt as given.
  context: z.union([z.string().max(LONG_TEXT_MAX), z.record(z.string(), z.unknown())]).nullish(),
});

const controlDiffEntry = z.object({
  controlKey: optionalText(SHORT_TEXT_MAX),
  text: optionalText(MEDIUM_TEXT_MAX),
});

export const frameworkMapBody = z.object({
  fromPackId: z.string().min(1).max(SHORT_TEXT_MAX),
  toPackId: z.string().min(1).max(SHORT_TEXT_MAX),
  // The handler reads the first 80 of each list; longer lists are refused here
  // well before they could fill the 100 KB body.
  removed: z.array(controlDiffEntry).max(500).nullish(),
  added: z.array(controlDiffEntry).max(500).nullish(),
});

export const govAssessmentBody = z.object({
  name: optionalText(SHORT_TEXT_MAX),
  vendorType: optionalText(SHORT_TEXT_MAX),
  sector: optionalText(SHORT_TEXT_MAX),
  country: optionalText(SHORT_TEXT_MAX),
  services: optionalText(FORM_TEXT_MAX),
  frameworks: optionalText(FORM_TEXT_MAX),
  incidents: optionalText(FORM_TEXT_MAX),
  agencyMode: optionalText(40),
});

export const grantReportBody = z.object({
  agencyMode: optionalText(40),
});

export const trustExplainBody = z.object({
  scoreDetails: z
    .object({
      overallScore: optionalScore,
      complianceHealth: optionalScore,
      vendorRiskHealth: optionalScore,
      evidenceHealth: optionalScore,
      controlCoverage: optionalScore,
      incidentExposure: optionalScore,
    })
    .nullish(),
});

export const evidenceReviewBody = z.object({
  documentType: optionalText(SHORT_TEXT_MAX),
  fileName: optionalText(SHORT_TEXT_MAX),
  fileContent: optionalText(LONG_TEXT_MAX),
  vendorName: optionalText(SHORT_TEXT_MAX),
});

export const remediationPlanBody = z.object({
  finding: optionalText(FORM_TEXT_MAX),
  recommendation: optionalText(FORM_TEXT_MAX),
  vendorName: optionalText(SHORT_TEXT_MAX),
});

export const analyzeEmailsBody = z.object({
  emails: z
    .array(
      z.object({
        id: optionalText(SHORT_TEXT_MAX),
        // Raw mail headers: longer than a form field.
        subject: optionalText(MEDIUM_TEXT_MAX),
        from: optionalText(MEDIUM_TEXT_MAX),
        date: optionalText(SHORT_TEXT_MAX),
        snippet: optionalText(MEDIUM_TEXT_MAX),
      }),
    )
    .max(50)
    .nullish(),
});

export const proposeAnswersBody = z.object({
  vendorName: optionalText(SHORT_TEXT_MAX),
  assessmentId: idText.nullish().or(z.literal('')),
  // The handler reads the first 20 names and the first 40 questions.
  evidenceFileNames: z.array(z.string().max(500)).max(200).nullish(),
  questions: z
    .array(
      z.object({
        id: z.union([z.string().max(SHORT_TEXT_MAX), z.number()]).nullish(),
        question: optionalText(MEDIUM_TEXT_MAX),
        options: z.array(z.unknown()).max(50).nullish(),
      }),
    )
    .max(200)
    .nullish(),
});
