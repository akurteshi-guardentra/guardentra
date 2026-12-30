import { GoogleGenAI } from '@google/genai';
import { GEMINI_TIMEOUT_MS, geminiGenerateRequest } from './geminiDeadline.ts';
import { buildSupportSystemInstruction, SUPPORT_PROMPT_VERSION } from './supportKnowledge.ts';
import { SUPPORT_REPLY_MAX_CHARS, type SupportTurn } from './supportNotes.ts';
import { SUPPORT_EMAIL } from '../../src/lib/brand.ts';

export const SUPPORT_MODEL = 'gemini-3.5-flash';
/** Only the latest turns go to the model; older ones stay in the stored chat. */
export const SUPPORT_HISTORY_TURNS = 12;
/** Room for the model's own reasoning tokens too; the stored answer is cut to SUPPORT_REPLY_MAX_CHARS. */
export const SUPPORT_MAX_OUTPUT_TOKENS = 1_500;

export interface SupportModelRequest {
  systemInstruction: string;
  contents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }>;
}

/**
 * The whole input of a support model call: the fixed instruction and product
 * text, and this conversation's own latest messages. There is deliberately no
 * parameter through which a caller could add a workspace, a user or any stored
 * data (#531).
 */
export function buildSupportModelRequest(turns: readonly SupportTurn[]): SupportModelRequest {
  const recent = turns.slice(-SUPPORT_HISTORY_TURNS);
  // The API wants the first entry to be the visitor's.
  while (recent.length && recent[0].role === 'assistant') recent.shift();
  return {
    systemInstruction: buildSupportSystemInstruction(),
    contents: recent.map((turn) => ({
      role: turn.role === 'assistant' ? ('model' as const) : ('user' as const),
      parts: [{ text: turn.text }],
    })),
  };
}

export type SupportModel = (request: SupportModelRequest) => Promise<{ text: string; model: string }>;

const isPlaceholderKey = (key: string) => {
  const k = key.trim().toLowerCase();
  return k === '' || k.startsWith('your_gemini_api_key') || k === 'todo' || k.includes('placeholder');
};

/** null when this environment has no model key: the chat then only offers a person. */
export function createGeminiSupportModel(env: NodeJS.ProcessEnv = process.env): SupportModel | null {
  const key = String(env.GEMINI_API_KEY || '');
  if (isPlaceholderKey(key)) return null;
  const ai = new GoogleGenAI({ apiKey: key, httpOptions: { timeout: GEMINI_TIMEOUT_MS } });
  return async (request) => {
    const response = await ai.models.generateContent(
      geminiGenerateRequest({
        model: SUPPORT_MODEL,
        contents: request.contents,
        config: {
          systemInstruction: request.systemInstruction,
          temperature: 0.2,
          maxOutputTokens: SUPPORT_MAX_OUTPUT_TOKENS,
        },
      }),
    );
    return { text: response.text || '', model: response.modelVersion || SUPPORT_MODEL };
  };
}

export const SUPPORT_UNAVAILABLE_REPLY =
  `I can't answer right now. Please write to ${SUPPORT_EMAIL} or use "Talk to a person", and the Guardentra team will get back to you.`;
export const SUPPORT_FULL_REPLY =
  `This chat has reached its length limit. Please write to ${SUPPORT_EMAIL} or use "Talk to a person", and the Guardentra team will continue from here.`;

export function cleanReply(text: string): string {
  return text.trim().slice(0, SUPPORT_REPLY_MAX_CHARS);
}

export { SUPPORT_PROMPT_VERSION };
