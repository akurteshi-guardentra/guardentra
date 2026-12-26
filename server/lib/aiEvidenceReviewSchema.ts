import { Type } from '@google/genai';

/**
 * Response schema for the AI evidence review. It keeps the model to findings with
 * citations; the server still checks every quote against the stored answers.
 * Built per call because the shared test setup mocks @google/genai without `Type`.
 */
export function evidenceReviewSchema(withFiles = false) {
  return {
    type: Type.OBJECT,
    properties: {
      findings: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            type: { type: Type.STRING, enum: ['gap', 'contradiction', 'risk', 'strength'] },
            severity: { type: Type.STRING, enum: ['high', 'medium', 'low'] },
            title: { type: Type.STRING },
            detail: { type: Type.STRING },
            citations: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  sourceId: { type: Type.STRING },
                  field: {
                    type: Type.STRING,
                    enum: withFiles ? ['answer', 'comment', 'file'] : ['answer', 'comment'],
                  },
                  quote: { type: Type.STRING },
                },
                required: ['sourceId', 'field', 'quote'],
              },
            },
          },
          required: ['type', 'severity', 'title', 'detail', 'citations'],
        },
      },
    },
    required: ['findings'],
  };
}

/** Generation settings shared by the live route and the golden-set live run. */
export const EVIDENCE_REVIEW_MODEL = 'gemini-3.5-flash';
export function evidenceReviewConfig(withFiles = false) {
  return {
    responseMimeType: 'application/json',
    responseSchema: evidenceReviewSchema(withFiles),
    temperature: 0,
  };
}

/**
 * Response schema for the draft reading against the workspace's own vendor standard
 * (#436 B11): one entry per requirement. The server still checks every quote.
 */
export function standardCheckSchema() {
  return {
    type: Type.OBJECT,
    properties: {
      checks: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            requirementId: { type: Type.STRING },
            reading: { type: Type.STRING, enum: ['supports', 'conflicts', 'not_addressed'] },
            detail: { type: Type.STRING },
            citations: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  sourceId: { type: Type.STRING },
                  field: { type: Type.STRING, enum: ['answer', 'comment'] },
                  quote: { type: Type.STRING },
                },
                required: ['sourceId', 'field', 'quote'],
              },
            },
          },
          required: ['requirementId', 'reading', 'detail', 'citations'],
        },
      },
    },
    required: ['checks'],
  };
}

export function standardCheckConfig() {
  return {
    responseMimeType: 'application/json',
    responseSchema: standardCheckSchema(),
    temperature: 0,
  };
}
