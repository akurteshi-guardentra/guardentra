import { describe, expect, it } from 'vitest';
import {
  MAX_OPTIONS,
  MAX_QUESTIONNAIRES,
  MAX_QUESTIONS_PER_QUESTIONNAIRE,
  MAX_TOTAL_TEXT_BYTES,
  cleanText,
  questionnairesTextBytes,
  QuestionnaireInputError,
  buildCustomPortalQuestions,
  customControlKey,
  isCustomControlKey,
  parseQuestionnairesInput,
  pickQuestionnaires,
  questionnaireChangeCounts,
  sameQuestionnaires,
  storedQuestionnairesOf,
  type CustomQuestionnaire,
} from '../lib/customQuestionnaires/questionnaires';
import {
  handleCustomQuestionnairesRead,
  handleCustomQuestionnairesSave,
  storedCustomQuestionnairesOf,
  type CustomQuestionnairesStore,
  type StoredCustomQuestionnaires,
} from '../../server/lib/customQuestionnaires';
import { planAllowsFeature } from '../../server/lib/plans';
import { validateAssessmentWizard } from '../lib/vendor/validators';
import { buildQuestionsForPackIds, resolvePackIdsForFrameworks } from '../lib/vendor/frameworkPacks';
import { activitySentence } from '../lib/activityHistory';

function ids() {
  let n = 0;
  return (kind: 'questionnaire' | 'question') => `${kind === 'questionnaire' ? 'cq' : 'cqq'}_${++n}`;
}

const yesNo = (text: string, extra: Record<string, unknown> = {}) => ({ text, ...extra });

describe('#528 custom questionnaires: what an administrator may save', () => {
  it('stores a cleaned list with server ids, default answer type and default topic', () => {
    const out = parseQuestionnairesInput(
      [
        {
          name: '  Cloud   providers ',
          questions: [
            yesNo('Do you tell us before you move our data to another country?'),
            {
              text: 'Where is our data stored?',
              type: 'single_choice',
              options: [' In the EU ', '', 'In the US', 'Elsewhere'],
              category: 'Data Protection',
            },
          ],
        },
      ],
      [],
      ids(),
    );
    expect(out).toEqual([
      {
        id: 'cq_1',
        name: 'Cloud providers',
        questions: [
          {
            id: 'cqq_2',
            text: 'Do you tell us before you move our data to another country?',
            type: 'yesno',
            options: [],
            category: 'Company Profile',
          },
          {
            id: 'cqq_3',
            text: 'Where is our data stored?',
            type: 'single_choice',
            options: ['In the EU', 'In the US', 'Elsewhere'],
            category: 'Data Protection',
          },
        ],
      },
    ]);
  });

  it('keeps an id only where the stored list has it in the same place', () => {
    const stored: CustomQuestionnaire[] = [
      {
        id: 'cq_a',
        name: 'First',
        questions: [{ id: 'cqq_a1', text: 'Is our data encrypted when stored?', type: 'yesno', options: [], category: 'Data Protection' }],
      },
      {
        id: 'cq_b',
        name: 'Second',
        questions: [{ id: 'cqq_b1', text: 'Do you have cyber insurance?', type: 'yesno', options: [], category: 'Company Profile' }],
      },
    ];
    const out = parseQuestionnairesInput(
      [
        {
          id: 'cq_a',
          name: 'First, renamed',
          questions: [
            { id: 'cqq_a1', text: 'Is our data encrypted when it is stored?' },
            // A question id of another questionnaire, and an invented one: both get new ids.
            { id: 'cqq_b1', text: 'Do you test your backups every year?' },
            { id: 'cqq_invented', text: 'Do you have a named security contact?' },
          ],
        },
        // The same questionnaire id twice: the second is a new questionnaire.
        { id: 'cq_a', name: 'Copy', questions: [{ id: 'cqq_a1', text: 'Is our data encrypted when stored?' }] },
        { id: 'cq_unknown', name: 'Invented', questions: [yesNo('Do you have cyber insurance?')] },
      ],
      stored,
      ids(),
    );
    expect(out[0].id).toBe('cq_a');
    expect(out[0].questions.map((q) => q.id)).toEqual(['cqq_a1', 'cqq_1', 'cqq_2']);
    expect(out[1].id).toBe('cq_3');
    expect(out[1].questions[0].id).not.toBe('cqq_a1');
    expect(out[2].id).not.toBe('cq_unknown');
    expect(new Set(out.map((q) => q.id)).size).toBe(3);
  });

  it.each([
    ['not a list', { a: 1 }, /not valid/],
    ['too many questionnaires', Array.from({ length: MAX_QUESTIONNAIRES + 1 }, (_, i) => ({ name: `Name ${i}`, questions: [yesNo('Do you have cyber insurance?')] })), /at most 10/],
    ['no name', [{ name: ' ', questions: [yesNo('Do you have cyber insurance?')] }], /has no name/],
    ['short name', [{ name: 'ab', questions: [yesNo('Do you have cyber insurance?')] }], /too short/],
    ['long name', [{ name: 'x'.repeat(81), questions: [yesNo('Do you have cyber insurance?')] }], /longer than 80/],
    ['same name twice', [{ name: 'Cloud', questions: [yesNo('Do you have cyber insurance?')] }, { name: 'cloud', questions: [yesNo('Do you test your backups?')] }], /Rename one/],
    ['no questions', [{ name: 'Cloud', questions: [] }], /has no questions/],
    ['too many questions', [{ name: 'Cloud', questions: Array.from({ length: MAX_QUESTIONS_PER_QUESTIONNAIRE + 1 }, (_, i) => yesNo(`Is control number ${i} in place?`)) }], /at most 50/],
    ['empty question', [{ name: 'Cloud', questions: [yesNo('   ')] }], /is empty/],
    ['short question', [{ name: 'Cloud', questions: [yesNo('Insured?')] }], /too short/],
    ['long question', [{ name: 'Cloud', questions: [yesNo('x'.repeat(301))] }], /longer than 300/],
    ['repeated question', [{ name: 'Cloud', questions: [yesNo('Do you have cyber insurance?'), yesNo('do you have cyber  insurance?')] }], /repeats/],
    ['unknown answer type', [{ name: 'Cloud', questions: [yesNo('Do you have cyber insurance?', { type: 'free_text' })] }], /answer type/],
    ['unknown topic', [{ name: 'Cloud', questions: [yesNo('Do you have cyber insurance?', { category: 'Finance' })] }], /topic/],
    ['choices missing', [{ name: 'Cloud', questions: [yesNo('Where is our data stored?', { type: 'single_choice' })] }], /needs its answer choices/],
    ['one choice', [{ name: 'Cloud', questions: [yesNo('Where is our data stored?', { type: 'single_choice', options: ['EU', ' '] })] }], /at least 2/],
    ['too many choices', [{ name: 'Cloud', questions: [yesNo('Where is our data stored?', { type: 'multiple_choice', options: Array.from({ length: MAX_OPTIONS + 1 }, (_, i) => `Place ${i}`) })] }], /at most 8/],
    ['repeated choice', [{ name: 'Cloud', questions: [yesNo('Where is our data stored?', { type: 'single_choice', options: ['EU', 'eu'] })] }], /twice/],
    ['long choice', [{ name: 'Cloud', questions: [yesNo('Where is our data stored?', { type: 'single_choice', options: ['EU', 'x'.repeat(81)] })] }], /longer than 80/],
  ])('refuses: %s', (_label, input, message) => {
    expect(() => parseQuestionnairesInput(input, [], ids())).toThrow(QuestionnaireInputError);
    expect(() => parseQuestionnairesInput(input, [], ids())).toThrow(message as RegExp);
  });

  it('removes hidden and direction characters from names, questions and choices', () => {
    const out = parseQuestionnairesInput(
      [{ name: 'Clo\u200bud\u202e', questions: [{ text: 'Do you have\u0000 cyber insurance?', type: 'single_choice', options: ['Y\u202ees', 'No'] }] }],
      [],
      ids(),
    );
    expect(out[0].name).toBe('Clo ud');
    expect(out[0].questions[0].text).toBe('Do you have cyber insurance?');
    expect(out[0].questions[0].options).toEqual(['Y es', 'No']);
  });

  it('reads a stored document of another shape as nothing', () => {
    expect(storedQuestionnairesOf(null)).toEqual([]);
    expect(storedQuestionnairesOf([{ id: 'a', name: 'A', questions: [{ id: 'q', text: 'T', type: 'free', category: 'Access Control' }] }])).toEqual([]);
    expect(storedCustomQuestionnairesOf({ version: 'x', questionnaires: 'y' })).toMatchObject({ version: 0, questionnaires: [] });
  });

  it('counts what changed between two versions', () => {
    const before = parseQuestionnairesInput(
      [
        { name: 'Keep', questions: [yesNo('Do you have cyber insurance?')] },
        { name: 'Change', questions: [yesNo('Do you test your backups?')] },
        { name: 'Remove', questions: [yesNo('Do you have a security contact?')] },
      ],
      [],
      ids(),
    );
    const after = parseQuestionnairesInput(
      [
        { id: before[0].id, name: 'Keep', questions: [{ id: before[0].questions[0].id, text: 'Do you have cyber insurance?' }] },
        { id: before[1].id, name: 'Change', questions: [yesNo('Do you test your backups every year?')] },
        { name: 'Add', questions: [yesNo('Do you screen new staff?')] },
      ],
      before,
      (kind) => `${kind}_new_${Math.random()}`,
    );
    expect(questionnaireChangeCounts(before, after)).toEqual({ added: 1, removed: 1, changed: 1 });
    expect(sameQuestionnaires(before, before)).toBe(true);
    expect(sameQuestionnaires(before, after)).toBe(false);
  });
});

describe('#528 custom questionnaires: the questions an assessment gets', () => {
  const list: CustomQuestionnaire[] = [
    {
      id: 'cq_a',
      name: 'Cloud',
      questions: [
        { id: 'x1', text: 'Do you have cyber insurance?', type: 'yesno', options: [], category: 'Company Profile' },
        { id: 'x2', text: 'Where is our data stored?', type: 'multiple_choice', options: ['EU', 'US'], category: 'Data Protection' },
      ],
    },
    {
      id: 'cq_b',
      name: 'Agencies',
      questions: [
        { id: 'y1', text: 'do you have cyber insurance?', type: 'yesno', options: [], category: 'Company Profile' },
        { id: 'y2', text: 'Do you screen new staff?', type: 'yesno', options: [], category: 'Access Control' },
      ],
    },
  ];

  it('numbers them after the pack questions, with their own durable identity and answer choices', () => {
    const pack = buildQuestionsForPackIds(resolvePackIdsForFrameworks(['soc2']));
    const custom = buildCustomPortalQuestions([list[0]], pack);
    expect(custom).toEqual([
      {
        id: `q_${pack.length + 1}`,
        controlKey: 'custom:cq_a:x1',
        category: 'Company Profile',
        question: 'Do you have cyber insurance?',
        type: 'yesno',
        options: ['Yes', 'No', 'Partially', 'Not Applicable'],
        required: true,
      },
      {
        id: `q_${pack.length + 2}`,
        controlKey: 'custom:cq_a:x2',
        category: 'Data Protection',
        question: 'Where is our data stored?',
        type: 'multiple_choice',
        options: ['EU', 'US'],
        required: true,
      },
    ]);
    const all = [...pack, ...custom];
    expect(new Set(all.map((q) => q.id)).size).toBe(all.length);
    expect(isCustomControlKey(custom[0].controlKey)).toBe(true);
    expect(isCustomControlKey(pack[0].controlKey)).toBe(false);
    expect(customControlKey('a', 'b')).toBe('custom:a:b');
  });

  it('asks a question once when two chosen questionnaires, or a pack, already have the wording', () => {
    const both = buildCustomPortalQuestions(list);
    expect(both.map((q) => q.controlKey)).toEqual(['custom:cq_a:x1', 'custom:cq_a:x2', 'custom:cq_b:y2']);
    expect(both.map((q) => q.id)).toEqual(['q_1', 'q_2', 'q_3']);
    const pack = buildQuestionsForPackIds(resolvePackIdsForFrameworks(['soc2']));
    const copy: CustomQuestionnaire = {
      id: 'cq_c',
      name: 'Copy',
      questions: [{ id: 'z1', text: pack[0].question, type: 'yesno', options: [], category: 'Company Profile' }],
    };
    expect(buildCustomPortalQuestions([copy], pack)).toEqual([]);
  });

  it('picks by id, in the order chosen, and names what is not stored', () => {
    expect(pickQuestionnaires(list, ['cq_b', 'cq_gone', 'cq_a', 'cq_b'])).toEqual({
      chosen: [list[1], list[0]],
      missing: ['cq_gone'],
    });
  });

  it('lets the wizard continue with a questionnaire of the workspace alone', () => {
    expect(validateAssessmentWizard({ vendorId: 'v', frameworks: [] })).toBe('Select at least one framework.');
    expect(validateAssessmentWizard({ vendorId: 'v', frameworks: ['custom'] })).toMatch(/aren't available yet/);
    expect(validateAssessmentWizard({ vendorId: 'v', frameworks: [], customQuestionnaires: 1 })).toBeNull();
    expect(validateAssessmentWizard({ vendorId: '', frameworks: [], customQuestionnaires: 1 })).toBe('Select a vendor to continue.');
  });

  it('has a plain sentence in the activity history', () => {
    expect(
      activitySentence({ eventType: 'organization.custom_questionnaires_changed' } as Parameters<typeof activitySentence>[0]),
    ).toContain('changed the workspace’s own questionnaires');
  });
});

describe('#528 custom questionnaires: text of other scripts and the total size', () => {
  const id = (() => {
    let n = 0;
    return () => `id_${(n += 1)}`;
  })();
  const full = (text: string, options: string[] = []) =>
    Array.from({ length: MAX_QUESTIONNAIRES }, (_, q) => ({
      name: `Questionnaire number ${q + 1}`,
      questions: Array.from({ length: MAX_QUESTIONS_PER_QUESTIONNAIRE }, (_, i) => ({
        text: `${String(q * 100 + i).padStart(4, '0')} ${text}`.slice(0, 300),
        ...(options.length ? { type: 'multiple_choice', options } : {}),
      })),
    }));

  it('keeps the joiners Persian and Indic spelling need, and still removes hidden and direction characters', () => {
    expect(cleanText('می\u200cخواهم')).toBe('می\u200cخواهم');
    expect(cleanText('क्\u200dष')).toBe('क्\u200dष');
    expect(cleanText('ok\ufe0f')).toBe('ok\ufe0f');
    expect(cleanText('a\u200bb\u202ec\u2066d\u200fe')).toBe('a b c d e');
  });

  it('joiners alone are not text: not a name, not a question, and no way around "the same wording"', () => {
    expect(cleanText('\u200c\u200d\u200c')).toBe('');
    expect(cleanText('\u200dCloud')).toBe('Cloud');
    const question = (text: string) => [{ name: 'Cloud providers', questions: [{ text }] }];
    expect(() => parseQuestionnairesInput([{ name: '\u200c\u200d\u200c', questions: [] }], [], id)).toThrow(/has no name/);
    expect(() => parseQuestionnairesInput(question('\u200d'.repeat(12)), [], id)).toThrow(/is empty/);
    expect(() => parseQuestionnairesInput(question(`Short${'\u200d'.repeat(8)}?`), [], id)).toThrow(/too short/);
    expect(() =>
      parseQuestionnairesInput(
        [{ name: 'Cloud providers', questions: [{ text: 'Do you have cyber insurance?' }, { text: 'Do you have cyber\u200c insurance?' }] }],
        [],
        id,
      ),
    ).toThrow(/repeats an earlier question/);
    expect(() =>
      parseQuestionnairesInput(
        [
          { name: 'Cloud providers', questions: [{ text: 'Do you have cyber insurance?' }] },
          { name: 'Cloud\u200d providers', questions: [{ text: 'Do you have cyber insurance?' }] },
        ],
        [],
        id,
      ),
    ).toThrow(/Two questionnaires are called/);
    const asked = buildCustomPortalQuestions(
      [{ id: 'cq_a', name: 'Cloud', questions: [{ id: 'x1', text: 'Do you have\u200d cyber insurance?', type: 'yesno', options: [], category: 'Company Profile' }] }],
      [{ id: 'q_1', controlKey: 'k', category: 'Company Profile', question: 'Do you have cyber insurance?', type: 'yesno', options: [], required: true }] as any,
    );
    expect(asked).toHaveLength(0);
  });

  it('the longest length counts joiners too, and cleaning twice changes nothing', () => {
    const question = (text: string) => [{ name: 'Cloud providers', questions: [{ text }] }];
    const long = `Do you have cyber insurance?${'\u200d'.repeat(300)}`;
    expect(() => parseQuestionnairesInput(question(long), [], id)).toThrow(/longer than 300 characters/);
    expect(() =>
      parseQuestionnairesInput([{ name: `Cloud${'\ufe0f'.repeat(80)}`, questions: [{ text: 'Do you have cyber insurance?' }] }], [], id),
    ).toThrow(/longer than 80 characters/);
    expect(() =>
      parseQuestionnairesInput(
        [{ name: 'Cloud providers', questions: [{ text: 'Where is our data stored?', type: 'single_choice', options: ['EU', `US${'\u200d'.repeat(80)}`] }] }],
        [],
        id,
      ),
    ).toThrow(/longer than 80 characters/);
    for (const raw of ['\u200d \u200dCloud', ' \ufe0f\u200c Cloud\u200d ', 'می\u200cخواهم']) {
      expect(cleanText(cleanText(raw))).toBe(cleanText(raw));
    }
    expect(cleanText('\u200d \u200dCloud')).toBe('Cloud');
  });

  it('ten questionnaires of fifty full-length questions can be saved, and fit the save route', () => {
    const list = full('x'.repeat(300));
    const parsed = parseQuestionnairesInput(list, [], id);
    expect(parsed).toHaveLength(MAX_QUESTIONNAIRES);
    expect(questionnairesTextBytes(parsed)).toBeLessThanOrEqual(MAX_TOTAL_TEXT_BYTES);
    // What the Settings card sends for it stays under the route's 1 MB.
    const sent = JSON.stringify({
      questionnaires: parsed.map((q) => ({ ...q, questions: q.questions.map((x) => ({ ...x })) })),
      expectedVersion: 0,
    });
    expect(new TextEncoder().encode(sent).length).toBeLessThan(1024 * 1024);
  });

  it('refuses a list whose text together is larger than the limit, with a plain sentence', () => {
    const options = Array.from({ length: 8 }, (_, i) => `${i} ${'あ'.repeat(78)}`);
    expect(() => parseQuestionnairesInput(full('あ'.repeat(300), options), [], id)).toThrow(
      /more text than can be saved/,
    );
  });
});

describe('#528 custom questionnaires: the two routes', () => {
  const stored: StoredCustomQuestionnaires = {
    version: 3,
    questionnaires: [
      { id: 'cq_a', name: 'Cloud', questions: [{ id: 'x1', text: 'Do you have cyber insurance?', type: 'yesno', options: [], category: 'Company Profile' }] },
    ],
    updatedAt: '2026-12-30T09:00:00.000Z',
    updatedBy: 'u-admin',
    updatedByName: 'Ada Admin',
  };

  const PRO = planAllowsFeature({ planId: 'professional', subscriptionStatus: 'active' }, 'customQuestionnaires');
  const FREE = planAllowsFeature({}, 'customQuestionnaires');

  function res() {
    const out: any = { statusCode: 200, body: null, headers: {} as Record<string, string> };
    out.status = (n: number) => ((out.statusCode = n), out);
    out.json = (body: unknown) => ((out.body = body), out);
    out.setHeader = (k: string, v: string) => void (out.headers[k] = v);
    return out;
  }
  const req = (body?: unknown) => ({ headers: { authorization: 'Bearer t' }, body }) as any;

  function deps(over: {
    token?: Record<string, unknown>;
    user?: Record<string, unknown> | null;
    enabled?: boolean;
    free?: boolean;
    save?: CustomQuestionnairesStore['save'];
  } = {}) {
    const reads: string[] = [];
    const plans: string[] = [];
    const saves: unknown[] = [];
    const store: CustomQuestionnairesStore = {
      plan: async (organizationId) => {
        plans.push(organizationId);
        return over.free ? FREE : PRO;
      },
      read: async (organizationId) => {
        reads.push(organizationId);
        return stored;
      },
      save:
        over.save ||
        (async (input) => {
          saves.push(input);
          return { outcome: 'changed', stored: { ...stored, version: 4 }, plan: PRO };
        }),
    };
    return {
      reads,
      plans,
      saves,
      deps: {
        verifyIdToken: async () => ({ uid: 'u-admin', name: 'Ada Admin', ...(over.token || {}) }) as any,
        getUser: async () => (over.user === undefined ? { organizationId: 'org-a', role: 'admin' } : over.user),
        store,
        enabled: () => over.enabled !== false,
        now: () => new Date('2026-12-30T10:00:00.000Z'),
      },
    };
  }

  it('read: a member sees the list of the own workspace and may not edit', async () => {
    const d = deps({ user: { organizationId: 'org-a', role: 'member' } });
    const r = res();
    await handleCustomQuestionnairesRead(req(), r, d.deps);
    expect(r.statusCode).toBe(200);
    expect(d.reads).toEqual(['org-a']);
    expect(d.plans).toEqual(['org-a']);
    expect(r.body).toMatchObject({ available: true, canEdit: false, version: 3, plan: { allowed: true } });
    expect(r.body.questionnaires).toHaveLength(1);
    expect(r.headers['Cache-Control']).toBe('no-store');
  });

  it('read: switched off answers "not available" and reads nothing', async () => {
    const d = deps({ enabled: false });
    const r = res();
    await handleCustomQuestionnairesRead(req(), r, d.deps);
    expect(r.body).toEqual({ available: false, plan: null, canEdit: false, version: 0, updatedAt: '', updatedByName: '', questionnaires: [] });
    expect(d.reads).toEqual([]);
    expect(d.plans).toEqual([]);
  });

  it('read: a workspace below the Professional plan is told which plan has it, and its list is not read', async () => {
    expect(PRO.allowed).toBe(true);
    expect(FREE.allowed).toBe(false);
    const d = deps({ free: true });
    const r = res();
    await handleCustomQuestionnairesRead(req(), r, d.deps);
    expect(r.statusCode).toBe(200);
    expect(r.body).toMatchObject({
      available: true,
      canEdit: false,
      version: 0,
      questionnaires: [],
      plan: { allowed: false, feature: 'customQuestionnaires', requiredPlanId: 'professional', requiredPlanName: 'Professional' },
    });
    expect(d.reads).toEqual([]);
  });

  it('save: a workspace below the Professional plan is refused with 403 plan_feature_required', async () => {
    const r = res();
    await handleCustomQuestionnairesSave(
      req({ questionnaires: [], expectedVersion: 0 }),
      r,
      deps({ save: async () => ({ outcome: 'plan_required', decision: FREE }) }).deps,
    );
    expect(r.statusCode).toBe(403);
    expect(r.body).toEqual({
      error: 'Custom questionnaires is part of the Professional plan.',
      code: 'plan_feature_required',
      feature: 'customQuestionnaires',
      requiredPlan: 'professional',
    });
  });

  it('read: a vendor session, a person without a workspace and an unclaimed seat get nothing', async () => {
    for (const [over, status] of [
      [{ token: { portalAssessmentId: 'asm_1' } }, 404],
      [{ user: null }, 403],
      [{ user: { role: 'admin' } }, 403],
      [{ user: { organizationId: 'org-a', role: 'admin', seatCountApplied: false } }, 403],
    ] as const) {
      const d = deps(over as any);
      const r = res();
      await handleCustomQuestionnairesRead(req(), r, d.deps);
      expect(r.statusCode).toBe(status);
      expect(d.reads).toEqual([]);
    }
  });

  it('save: passes the raw list, the version looked at and the time to the store', async () => {
    const d = deps();
    const r = res();
    const questionnaires = [{ name: 'Cloud', questions: [{ text: 'Do you have cyber insurance?' }] }];
    await handleCustomQuestionnairesSave(req({ questionnaires, expectedVersion: 3 }), r, d.deps);
    expect(r.statusCode).toBe(200);
    expect(r.body).toMatchObject({
      changed: true,
      questionnaires: { version: 4, canEdit: true, available: true, plan: { allowed: true } },
    });
    expect(d.saves).toEqual([
      { actorUid: 'u-admin', actorName: 'Ada Admin', questionnaires, expectedVersion: 3, at: '2026-12-30T10:00:00.000Z' },
    ]);
  });

  it('save: refused when switched off, for a vendor session, a bad version and a bad list, without reaching the store', async () => {
    const good = { questionnaires: [{ name: 'Cloud', questions: [{ text: 'Do you have cyber insurance?' }] }], expectedVersion: 0 };
    for (const [over, body, status] of [
      [{ enabled: false }, good, 409],
      [{ token: { portalAssessmentId: 'asm_1' } }, good, 404],
      [{}, { ...good, expectedVersion: -1 }, 400],
      [{}, { ...good, expectedVersion: '0' }, 400],
      [{}, { questionnaires: [{ name: 'Cloud', questions: [] }], expectedVersion: 0 }, 400],
      [{}, undefined, 400],
    ] as const) {
      const d = deps(over as any);
      const r = res();
      await handleCustomQuestionnairesSave(req(body), r, d.deps);
      expect(r.statusCode).toBe(status);
      expect(d.saves).toEqual([]);
    }
  });

  it('save: not an administrator is 403; a newer version is 409 with that version', async () => {
    let r = res();
    await handleCustomQuestionnairesSave(
      req({ questionnaires: [], expectedVersion: 3 }),
      r,
      deps({ save: async () => ({ outcome: 'not_admin' }) }).deps,
    );
    expect(r.statusCode).toBe(403);
    expect(r.body.code).toBe('not_admin');

    r = res();
    await handleCustomQuestionnairesSave(
      req({ questionnaires: [], expectedVersion: 2 }),
      r,
      deps({ save: async () => ({ outcome: 'conflict', stored, plan: PRO }) }).deps,
    );
    expect(r.statusCode).toBe(409);
    expect(r.body).toMatchObject({ code: 'conflict', questionnaires: { version: 3 } });
  });
});
