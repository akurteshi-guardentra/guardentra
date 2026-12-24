import { describe, expect, it } from 'vitest';
import { FRAMEWORK_CATALOG } from '../lib/vendor/constants';
import { parseFrameworksParam } from '../lib/vendor/fastTrackTriage';
import {
  applyTierQuestionCap,
  buildQuestionsForPackIds,
  currentPackId,
  resolvePackIdsForFrameworks,
} from '../lib/vendor/frameworkPacks';
import {
  buildQuestionsForFrameworks,
  countQuestionsForFramework,
  isTopicOnlyControlKey,
  listBankItems,
  TOPIC_FRAMEWORK_IDS,
} from '../lib/vendor/questionBank';
import { UNSUPPORTED_AUTHORITY_CLAIM_RE } from '../lib/vendor/safePackWording';

describe('add-on topic packs (quantum readiness, AI and agent use)', () => {
  it('ships each topic as a current pack with its own questions', () => {
    expect(currentPackId('quantum_readiness')).toBe('quantum_readiness@2026');
    expect(currentPackId('ai_agent_use')).toBe('ai_agent_use@2026');
    expect(countQuestionsForFramework('quantum_readiness')).toBe(8);
    expect(countQuestionsForFramework('ai_agent_use')).toBe(10);
    for (const id of TOPIC_FRAMEWORK_IDS) {
      const entry = FRAMEWORK_CATALOG.find((f) => f.id === id);
      expect(entry?.questionCount).toBe(countQuestionsForFramework(id));
    }
  });

  it('keeps topic questions out of every existing pack and of the no-selection fallback', () => {
    const topicKeys = new Set(
      listBankItems()
        .filter((item) => item.frameworks.some((f) => TOPIC_FRAMEWORK_IDS.includes(f)))
        .map((item) => item.controlKey),
    );
    expect(topicKeys.size).toBe(18);
    for (const key of topicKeys) expect(isTopicOnlyControlKey(key)).toBe(true);

    const existing = ['nist_csf_2', 'soc2', 'iso27001', 'hipaa', 'pci_dss_4', 'cis_controls'] as const;
    const fromExisting = buildQuestionsForPackIds(resolvePackIdsForFrameworks([...existing]));
    expect(fromExisting.some((q) => topicKeys.has(q.controlKey))).toBe(false);
    expect(buildQuestionsForFrameworks([]).some((q) => topicKeys.has(q.controlKey))).toBe(false);
    expect(buildQuestionsForFrameworks([]).length).toBe(listBankItems().length - 18);
  });

  it('adds a topic to another pack without losing or repeating questions', () => {
    const soc2 = buildQuestionsForPackIds(resolvePackIdsForFrameworks(['soc2']));
    const both = buildQuestionsForPackIds(
      resolvePackIdsForFrameworks(['soc2', 'quantum_readiness', 'ai_agent_use']),
    );
    expect(both.length).toBe(soc2.length + 18);
    expect(new Set(both.map((q) => q.id)).size).toBe(both.length);
    expect(new Set(both.map((q) => q.controlKey)).size).toBe(both.length);
  });

  it('can be sent on its own', () => {
    const only = buildQuestionsForPackIds(resolvePackIdsForFrameworks(['quantum_readiness']));
    expect(only.length).toBe(8);
    expect(only.map((q) => q.id)).toEqual(only.map((_, i) => `q_${i + 1}`));
  });

  it('the tier size limit never drops a picked topic and leaves other selections unchanged', () => {
    const withoutTopic = buildQuestionsForPackIds(resolvePackIdsForFrameworks(['soc2', 'iso27001']));
    expect(applyTierQuestionCap(withoutTopic, 'Lite')).toEqual(withoutTopic.slice(0, 20));

    const withTopic = buildQuestionsForPackIds(
      resolvePackIdsForFrameworks(['soc2', 'iso27001', 'ai_agent_use']),
    );
    const capped = applyTierQuestionCap(withTopic, 'Lite');
    const topic = capped.filter((q) => isTopicOnlyControlKey(q.controlKey));
    expect(topic.length).toBe(10);
    expect(capped.length).toBe(30);
    // The same 20 ordinary questions as without the topic.
    expect(capped.filter((q) => !isTopicOnlyControlKey(q.controlKey)).map((q) => q.controlKey)).toEqual(
      withoutTopic.slice(0, 20).map((q) => q.controlKey),
    );
    // Ids stay unique and in the order the vendor answers.
    expect(capped.map((q) => q.id)).toEqual(capped.map((_, i) => `q_${i + 1}`));

    // Under the limit nothing changes at all.
    expect(applyTierQuestionCap(withTopic, 'Enhanced')).toEqual(withTopic);
    expect(applyTierQuestionCap(withTopic, null)).toEqual(withTopic);
  });

  it('accepts the topics from the address and makes no authority claim in their text', () => {
    expect(parseFrameworksParam('soc2,quantum_readiness,ai_agent_use,nope')).toEqual([
      'soc2',
      'quantum_readiness',
      'ai_agent_use',
    ]);
    for (const item of listBankItems().filter((i) => isTopicOnlyControlKey(i.controlKey))) {
      expect(item.text).not.toMatch(UNSUPPORTED_AUTHORITY_CLAIM_RE);
      expect(item.text.endsWith('?')).toBe(true);
      if (item.type && item.type !== 'yesno') expect(item.choices?.length).toBeGreaterThan(1);
    }
  });
});
