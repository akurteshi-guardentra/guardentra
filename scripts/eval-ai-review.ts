/**
 * AI evidence review golden-set scorecard (#335).
 *
 *   npm run eval:ai                  replay: fixture replies, no network, no key
 *   npm run eval:ai -- --live        real model; needs GEMINI_API_KEY in the environment
 *   npm run eval:ai -- --json out.json
 *
 * Live mode sends only the synthetic golden-set text to the Gemini API. It never
 * reads Firestore or any customer data. Each live run makes one request per case.
 */
import fs from 'node:fs';
import path from 'node:path';
import { GoogleGenAI } from '@google/genai';
import { formatScorecard, runGoldenEval, type GoldenCase } from '../src/lib/aiReview/goldenEval.ts';
import { EVIDENCE_REVIEW_MODEL, evidenceReviewConfig } from '../server/lib/aiEvidenceReviewSchema.ts';
import { GEMINI_TIMEOUT_MS, geminiGenerateRequest } from '../server/lib/geminiDeadline.ts';

const args = process.argv.slice(2);
const live = args.includes('--live');
const jsonAt = args.indexOf('--json');
const jsonOut = jsonAt >= 0 ? args[jsonAt + 1] : '';

const file = path.resolve('src/tests/fixtures/aiReviewGolden/cases.json');
const cases = JSON.parse(fs.readFileSync(file, 'utf8')).cases as GoldenCase[];

async function main() {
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
    card = await runGoldenEval(cases, {
      mode: 'live',
      generate: async (prompt) => {
        const response = await ai.models.generateContent(
          geminiGenerateRequest({ model, contents: prompt, config: evidenceReviewConfig() }),
        );
        return response.text || '';
      },
    });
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
