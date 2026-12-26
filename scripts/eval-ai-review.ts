/**
 * AI evidence review golden-set scorecard (#335).
 *
 *   npm run eval:ai                  replay: fixture replies, no network, no key
 *   npm run eval:ai -- --live        real model; needs GEMINI_API_KEY in the environment
 *   npm run eval:ai -- --json out.json
 *   npm run eval:ai -- --live --files-only   only the cases with uploaded documents (#437)
 *   npm run eval:ai -- --standard            the reading against a vendor standard (#436 B11), replay
 *   npm run eval:ai -- --standard --live     the same against the real model: one request per case
 *
 * AI_REVIEW_EVAL_MODEL picks another model for a live run. A live run prints the
 * token counts the API reported, so the cost of a review can be read off it.
 *
 * Live mode sends only the synthetic golden-set text to the Gemini API. It never
 * reads Firestore or any customer data. Each live run makes one request per case.
 */
import fs from 'node:fs';
import path from 'node:path';
import { GoogleGenAI } from '@google/genai';
import { formatScorecard, runGoldenEval, type GoldenCase } from '../src/lib/aiReview/goldenEval.ts';
import {
  formatStandardScorecard,
  runStandardGoldenEval,
  type StandardGoldenCase,
} from '../src/lib/vendorStandard/standardGolden.ts';
import { EVIDENCE_REVIEW_MODEL, evidenceReviewConfig, standardCheckConfig } from '../server/lib/aiEvidenceReviewSchema.ts';
import {
  GEMINI_EVIDENCE_REVIEW_TIMEOUT_MS,
  GEMINI_FILE_REVIEW_TIMEOUT_MS,
  GEMINI_TIMEOUT_MS,
  geminiGenerateRequest,
} from '../server/lib/geminiDeadline.ts';

const args = process.argv.slice(2);
const live = args.includes('--live');
const jsonAt = args.indexOf('--json');
const jsonOut = jsonAt >= 0 ? args[jsonAt + 1] : '';

const file = path.resolve('src/tests/fixtures/aiReviewGolden/cases.json');
const allCases = JSON.parse(fs.readFileSync(file, 'utf8')).cases as GoldenCase[];
const cases = args.includes('--files-only')
  ? allCases.filter((c) => (c.files || []).length > 0)
  : allCases;

/** The reading against a vendor standard (#436 B11): its own made-up cases and its own gate. */
async function standardMain() {
  const standardFile = path.resolve('src/tests/fixtures/standardCheckGolden/cases.json');
  const standardCases = JSON.parse(fs.readFileSync(standardFile, 'utf8')).cases as StandardGoldenCase[];
  let card;
  if (live) {
    const apiKey = (process.env.GEMINI_API_KEY || '').trim();
    if (!apiKey) {
      console.error('--live needs GEMINI_API_KEY in the environment. Nothing was run.');
      process.exit(2);
    }
    const model = (process.env.AI_REVIEW_EVAL_MODEL || EVIDENCE_REVIEW_MODEL).trim();
    const ai = new GoogleGenAI({ apiKey, httpOptions: { timeout: GEMINI_TIMEOUT_MS } });
    console.log(`Live run against ${model}: ${standardCases.length} requests.`);
    const usage = { input: 0, output: 0 };
    card = await runStandardGoldenEval(standardCases, {
      mode: 'live',
      generate: async (prompt) => {
        const response = await ai.models.generateContent(
          geminiGenerateRequest({
            model,
            contents: prompt,
            config: standardCheckConfig(),
            timeoutMs: GEMINI_EVIDENCE_REVIEW_TIMEOUT_MS,
          }),
        );
        const meta = response.usageMetadata;
        usage.input += meta?.promptTokenCount || 0;
        usage.output += (meta?.candidatesTokenCount || 0) + (meta?.thoughtsTokenCount || 0);
        return response.text || '';
      },
    });
    console.log(`Tokens reported by the API: ${usage.input} input, ${usage.output} output (with thinking).`);
  } else {
    card = await runStandardGoldenEval(standardCases, { mode: 'replay' });
  }
  console.log(formatStandardScorecard(card));
  if (jsonOut) {
    fs.writeFileSync(jsonOut, `${JSON.stringify({ ranAt: new Date().toISOString(), ...card }, null, 2)}\n`);
  }
  process.exit(card.pass ? 0 : 1);
}

async function main() {
  if (args.includes('--standard')) return standardMain();
  let card;
  if (live) {
    const apiKey = (process.env.GEMINI_API_KEY || '').trim();
    if (!apiKey) {
      console.error('--live needs GEMINI_API_KEY in the environment. Nothing was run.');
      process.exit(2);
    }
    const model = (process.env.AI_REVIEW_EVAL_MODEL || EVIDENCE_REVIEW_MODEL).trim();
    const ai = new GoogleGenAI({ apiKey, httpOptions: { timeout: GEMINI_TIMEOUT_MS } });
    console.log(`Live run against ${model}: ${cases.length} requests.`);
    const usage = { input: 0, output: 0 };
    card = await runGoldenEval(cases, {
      mode: 'live',
      generate: async (prompt, testCase) => {
        const withFiles = (testCase.files || []).length > 0;
        const response = await ai.models.generateContent(
          geminiGenerateRequest({
            model,
            contents: prompt,
            config: evidenceReviewConfig(withFiles),
            timeoutMs: withFiles ? GEMINI_FILE_REVIEW_TIMEOUT_MS : undefined,
          }),
        );
        const meta = response.usageMetadata;
        usage.input += meta?.promptTokenCount || 0;
        usage.output += (meta?.candidatesTokenCount || 0) + (meta?.thoughtsTokenCount || 0);
        return response.text || '';
      },
    });
    console.log(`Tokens reported by the API: ${usage.input} input, ${usage.output} output (with thinking).`);
  } else {
    card = await runGoldenEval(cases, { mode: 'replay' });
  }
  console.log(formatScorecard(card));
  if (jsonOut) {
    fs.writeFileSync(jsonOut, `${JSON.stringify({ ranAt: new Date().toISOString(), ...card }, null, 2)}\n`);
  }
  process.exit(card.pass ? 0 : 1);
}

main().catch((err) => {
  console.error('eval failed to run:', err instanceof Error ? err.message : err);
  process.exit(2);
});
