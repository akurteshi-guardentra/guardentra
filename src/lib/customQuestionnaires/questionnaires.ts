/**
 * Custom questionnaires (#528): a workspace's own questions for vendors.
 *
 * An administrator writes named questionnaires in Settings. A sender picks one or
 * more of them in "New assessment"; the server copies their questions into the
 * assessment next to the framework pack questions, so the vendor answers them in
 * the same questionnaire and a later edit never changes what was already sent.
 *
 * This module is pure (no network, no Firestore): the server routes, the screens
 * and the tests all run the same code.
 */
import type { PortalQuestion } from '../vendor/questionBank.ts';
import type { QuestionCategory, QuestionType } from '../vendor/types.ts';

export const MAX_QUESTIONNAIRES = 10;
export const MAX_QUESTIONS_PER_QUESTIONNAIRE = 50;
/**
 * All names, questions and answers of a workspace together, in bytes (UTF-8).
 * Ten questionnaires of fifty questions at full length fit in plain Latin text;
 * the limit keeps the stored document and the save request well inside what the
 * database and the save route accept, whatever the script.
 */
export const MAX_TOTAL_TEXT_BYTES = 300_000;
/** Across every questionnaire added to one assessment, so the stored assessment stays small. */
export const MAX_CUSTOM_QUESTIONS_PER_ASSESSMENT = 100;
export const MIN_NAME_CHARS = 3;
export const MAX_NAME_CHARS = 80;
export const MIN_QUESTION_CHARS = 10;
export const MAX_QUESTION_CHARS = 300;
export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 8;
export const MAX_OPTION_CHARS = 80;

/** The answer rail every framework question uses. */
export const YES_NO_OPTIONS: readonly string[] = ['Yes', 'No', 'Partially', 'Not Applicable'];

/** The topics a vendor's questionnaire is divided into; a custom question sits under one of them. */
export const CUSTOM_QUESTION_TOPICS: readonly QuestionCategory[] = [
  'Company Profile',
  'Access Control',
  'Data Protection',
  'Incident Response',
  'Business Continuity',
];
export const DEFAULT_CUSTOM_TOPIC: QuestionCategory = 'Company Profile';

export const CUSTOM_QUESTION_TYPES: readonly QuestionType[] = ['yesno', 'single_choice', 'multiple_choice'];

export type CustomQuestion = {
  id: string;
  text: string;
  type: QuestionType;
  /** The administrator's own answer choices. Empty for 'yesno'. */
  options: string[];
  category: QuestionCategory;
};

export type CustomQuestionnaire = {
  id: string;
  name: string;
  questions: CustomQuestion[];
};

export class QuestionnaireInputError extends Error {}

// Control characters, invisible spaces and direction overrides: they can hide or
// reorder words for a reader and have no place in a question a vendor is asked.
// Kept on purpose: the joiners U+200C and U+200D (Persian and Indic spelling, emoji)
// and the variation selectors U+FE00-FE0F (how a character is drawn).
// eslint-disable-next-line no-control-regex
const UNPRINTABLE = /[\u0000-\u001f\u007f-\u009f\u00ad\u034f\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

// The kept joiners and variation selectors draw nothing on their own, so they
// never count as text: not for "is it empty", the shortest length or "the same wording".
const INVISIBLE_KEPT = /[\u200c\u200d\ufe00-\ufe0f]/g;
const visible = (text: string) => text.replace(INVISIBLE_KEPT, '');

export function cleanText(value: unknown): string {
  if (typeof value !== 'string') return '';
  const cleaned = value
    .replace(UNPRINTABLE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    // A joiner has nothing to join at the start of a text.
    .replace(/^[\s\u200c\u200d\ufe00-\ufe0f]+/, '');
  return visible(cleaned).trim() ? cleaned : '';
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

// The shortest length counts what a reader sees; the longest counts everything stored.
const chars = (text: string) => Array.from(visible(text)).length;
const storedChars = (text: string) => Array.from(text).length;
const fold = (text: string) => visible(text).toLocaleLowerCase('en-US');

function parseOptions(raw: unknown, where: string): string[] {
  if (!Array.isArray(raw)) throw new QuestionnaireInputError(`${where} needs its answer choices.`);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const option = cleanText(entry);
    // An empty line in the editor is not a choice.
    if (!option) continue;
    if (storedChars(option) > MAX_OPTION_CHARS) {
      throw new QuestionnaireInputError(`${where} has an answer choice longer than ${MAX_OPTION_CHARS} characters.`);
    }
    if (seen.has(fold(option))) throw new QuestionnaireInputError(`${where} has the answer choice "${option}" twice.`);
    seen.add(fold(option));
    out.push(option);
  }
  if (out.length < MIN_OPTIONS) throw new QuestionnaireInputError(`${where} needs at least ${MIN_OPTIONS} answer choices.`);
  if (out.length > MAX_OPTIONS) throw new QuestionnaireInputError(`${where} can have at most ${MAX_OPTIONS} answer choices.`);
  return out;
}

/**
 * Turns what the Settings screen sent into the list to store.
 *
 * A questionnaire or a question keeps its id only when the stored list already has
 * that id in the same place (a question id under the same questionnaire), so a
 * vendor's earlier answer to it can still be matched; every other entry gets a new
 * id from the server. An empty list is allowed and means the workspace has none.
 */
/** The bytes (UTF-8) of every name, question and answer together. */
export function questionnairesTextBytes(list: readonly CustomQuestionnaire[]): number {
  const bytes = (value: string) => new TextEncoder().encode(value).length;
  return list.reduce(
    (sum, q) =>
      sum +
      bytes(q.name) +
      q.questions.reduce((inner, x) => inner + bytes(x.text) + x.options.reduce((o, v) => o + bytes(v), 0), 0),
    0,
  );
}

export function parseQuestionnairesInput(
  raw: unknown,
  stored: readonly CustomQuestionnaire[],
  newId: (kind: 'questionnaire' | 'question') => string,
): CustomQuestionnaire[] {
  if (!Array.isArray(raw)) throw new QuestionnaireInputError('The list of questionnaires is not valid.');
  if (raw.length > MAX_QUESTIONNAIRES) {
    throw new QuestionnaireInputError(`A workspace can have at most ${MAX_QUESTIONNAIRES} questionnaires of its own.`);
  }
  const storedById = new Map(stored.map((q) => [q.id, q]));
  const usedIds = new Set<string>();
  const usedNames = new Set<string>();
  const out: CustomQuestionnaire[] = [];

  raw.forEach((entry, index) => {
    const item = record(entry);
    const name = cleanText(item.name);
    const label = name ? `"${name}"` : `Questionnaire ${index + 1}`;
    if (!name) throw new QuestionnaireInputError(`Questionnaire ${index + 1} has no name. Give it one or remove it.`);
    if (chars(name) < MIN_NAME_CHARS) throw new QuestionnaireInputError(`The name ${label} is too short.`);
    if (storedChars(name) > MAX_NAME_CHARS) {
      throw new QuestionnaireInputError(`The name of questionnaire ${index + 1} is longer than ${MAX_NAME_CHARS} characters.`);
    }
    if (usedNames.has(fold(name))) throw new QuestionnaireInputError(`Two questionnaires are called ${label}. Rename one.`);
    usedNames.add(fold(name));

    const givenId = typeof item.id === 'string' ? item.id.trim() : '';
    const previous = givenId && !usedIds.has(givenId) ? storedById.get(givenId) : undefined;
    let id = previous ? givenId : '';
    while (!id || usedIds.has(id) || (!previous && storedById.has(id))) id = newId('questionnaire');
    usedIds.add(id);

    const rawQuestions = item.questions;
    if (!Array.isArray(rawQuestions) || rawQuestions.length === 0) {
      throw new QuestionnaireInputError(`${label} has no questions. Add one or remove the questionnaire.`);
    }
    if (rawQuestions.length > MAX_QUESTIONS_PER_QUESTIONNAIRE) {
      throw new QuestionnaireInputError(`${label} can have at most ${MAX_QUESTIONS_PER_QUESTIONNAIRE} questions.`);
    }
    const knownQuestionIds = new Set((previous?.questions || []).map((q) => q.id));
    const usedQuestionIds = new Set<string>();
    const usedTexts = new Set<string>();
    const questions: CustomQuestion[] = rawQuestions.map((rawQuestion, qIndex) => {
      const q = record(rawQuestion);
      const where = `Question ${qIndex + 1} of ${label}`;
      const text = cleanText(q.text);
      if (!text) throw new QuestionnaireInputError(`${where} is empty. Write it or remove it.`);
      if (chars(text) < MIN_QUESTION_CHARS) {
        throw new QuestionnaireInputError(`${where} is too short for a vendor to answer. Write a full question.`);
      }
      if (storedChars(text) > MAX_QUESTION_CHARS) {
        throw new QuestionnaireInputError(`${where} is longer than ${MAX_QUESTION_CHARS} characters. Split it in two.`);
      }
      if (usedTexts.has(fold(text))) throw new QuestionnaireInputError(`${where} repeats an earlier question.`);
      usedTexts.add(fold(text));

      const type = (q.type === undefined || q.type === null || q.type === '' ? 'yesno' : q.type) as QuestionType;
      if (!CUSTOM_QUESTION_TYPES.includes(type)) throw new QuestionnaireInputError(`${where} has an answer type that is not known.`);
      const options = type === 'yesno' ? [] : parseOptions(q.options, where);

      const category = (q.category === undefined || q.category === null || q.category === ''
        ? DEFAULT_CUSTOM_TOPIC
        : q.category) as QuestionCategory;
      if (!CUSTOM_QUESTION_TOPICS.includes(category)) throw new QuestionnaireInputError(`${where} has a topic that is not known.`);

      const givenQuestionId = typeof q.id === 'string' ? q.id.trim() : '';
      const keep = givenQuestionId && knownQuestionIds.has(givenQuestionId) && !usedQuestionIds.has(givenQuestionId);
      let questionId = keep ? givenQuestionId : '';
      while (!questionId || usedQuestionIds.has(questionId) || (!keep && knownQuestionIds.has(questionId))) {
        questionId = newId('question');
      }
      usedQuestionIds.add(questionId);
      return { id: questionId, text, type, options, category };
    });
    out.push({ id, name, questions });
  });
  if (questionnairesTextBytes(out) > MAX_TOTAL_TEXT_BYTES) {
    throw new QuestionnaireInputError(
      'Your questionnaires together hold more text than can be saved. Shorten some questions or remove a questionnaire.',
    );
  }
  return out;
}

/** Reads what is stored defensively: anything of another shape is left out. */
export function storedQuestionnairesOf(raw: unknown): CustomQuestionnaire[] {
  const out: CustomQuestionnaire[] = [];
  const seen = new Set<string>();
  for (const entry of Array.isArray(raw) ? raw : []) {
    const item = record(entry);
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    const name = cleanText(item.name);
    if (!id || !name || seen.has(id)) continue;
    const questions: CustomQuestion[] = [];
    const seenQuestions = new Set<string>();
    for (const rawQuestion of Array.isArray(item.questions) ? item.questions : []) {
      const q = record(rawQuestion);
      const questionId = typeof q.id === 'string' ? q.id.trim() : '';
      const text = cleanText(q.text);
      const type = q.type as QuestionType;
      const category = q.category as QuestionCategory;
      if (!questionId || !text || seenQuestions.has(questionId)) continue;
      if (!CUSTOM_QUESTION_TYPES.includes(type) || !CUSTOM_QUESTION_TOPICS.includes(category)) continue;
      const options =
        type === 'yesno'
          ? []
          : (Array.isArray(q.options) ? q.options : []).map(cleanText).filter(Boolean);
      if (type !== 'yesno' && options.length < MIN_OPTIONS) continue;
      seenQuestions.add(questionId);
      questions.push({ id: questionId, text, type, options, category });
    }
    if (!questions.length) continue;
    seen.add(id);
    out.push({ id, name, questions });
  }
  return out;
}

/** Stable text of the whole list, for the hash that names exactly what was saved. */
export function canonicalQuestionnairesText(list: readonly CustomQuestionnaire[]): string {
  return JSON.stringify(
    list.map((q) => [q.id, q.name, q.questions.map((x) => [x.id, x.text, x.type, x.options, x.category])]),
  );
}

export function sameQuestionnaires(a: readonly CustomQuestionnaire[], b: readonly CustomQuestionnaire[]): boolean {
  return canonicalQuestionnairesText(a) === canonicalQuestionnairesText(b);
}

/** What changed between two versions, as counts for the activity history. */
export function questionnaireChangeCounts(
  before: readonly CustomQuestionnaire[],
  after: readonly CustomQuestionnaire[],
): { added: number; removed: number; changed: number } {
  const beforeById = new Map(before.map((q) => [q.id, q]));
  const afterIds = new Set(after.map((q) => q.id));
  let added = 0;
  let changed = 0;
  for (const q of after) {
    const old = beforeById.get(q.id);
    if (!old) added += 1;
    else if (!sameQuestionnaires([old], [q])) changed += 1;
  }
  const removed = before.filter((q) => !afterIds.has(q.id)).length;
  return { added, removed, changed };
}

export const CUSTOM_CONTROL_KEY_PREFIX = 'custom:';

/** The durable identity of a custom question inside an assessment. */
export function customControlKey(questionnaireId: string, questionId: string): string {
  return `${CUSTOM_CONTROL_KEY_PREFIX}${questionnaireId}:${questionId}`;
}

export function isCustomControlKey(controlKey: unknown): boolean {
  return typeof controlKey === 'string' && controlKey.startsWith(CUSTOM_CONTROL_KEY_PREFIX);
}

/**
 * The questions an assessment gets from the chosen questionnaires, in the order
 * chosen, numbered after the `existing` framework pack questions. A question that
 * is in two chosen questionnaires with the same wording is asked once.
 */
export function buildCustomPortalQuestions(
  chosen: readonly CustomQuestionnaire[],
  existing: readonly PortalQuestion[] = [],
): PortalQuestion[] {
  const out: PortalQuestion[] = [];
  const asked = new Set(existing.map((q) => fold(cleanText(q.question))));
  let next = existing.length;
  for (const questionnaire of chosen) {
    for (const q of questionnaire.questions) {
      const wording = fold(q.text);
      if (asked.has(wording)) continue;
      asked.add(wording);
      next += 1;
      out.push({
        id: `q_${next}`,
        controlKey: customControlKey(questionnaire.id, q.id),
        category: q.category,
        question: q.text,
        type: q.type,
        options: q.type === 'yesno' ? [...YES_NO_OPTIONS] : [...q.options],
        required: true,
      });
    }
  }
  return out;
}

/** Picks the stored questionnaires for the ids a sender chose; `missing` lists ids that are not stored. */
export function pickQuestionnaires(
  stored: readonly CustomQuestionnaire[],
  ids: readonly string[],
): { chosen: CustomQuestionnaire[]; missing: string[] } {
  const byId = new Map(stored.map((q) => [q.id, q]));
  const chosen: CustomQuestionnaire[] = [];
  const missing: string[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const found = byId.get(id);
    if (found) chosen.push(found);
    else missing.push(id);
  }
  return { chosen, missing };
}
