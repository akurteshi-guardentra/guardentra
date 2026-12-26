import { describe, expect, it } from 'vitest';
import {
  baselineAfterWrite,
  draftFieldChanges,
  mergeRemoteDraft,
  sameDraftValue,
  toDraftMaps,
} from '../lib/vendor/portalSharedDraft';

const maps = (answers: Record<string, unknown>, comments: Record<string, unknown> = {}) =>
  toDraftMaps({ answers, comments });

describe('portal draft: a save writes only what this browser changed (#436 B8)', () => {
  it('lists the changed questions and nothing else', () => {
    const changes = draftFieldChanges(
      maps({ q1: 'Yes', q2: 'No' }, { q1: 'note' }),
      maps({ q1: 'Yes', q2: 'Partially', q3: ['A', 'B'] }, { q1: 'note' }),
    );
    expect(changes).toEqual([
      { map: 'answers', key: 'q2', value: 'Partially' },
      { map: 'answers', key: 'q3', value: ['A', 'B'] },
    ]);
  });

  it('an entry taken away locally is removed, and an empty value equals a missing one', () => {
    expect(draftFieldChanges(maps({ q1: 'Yes' }), maps({}))).toEqual([{ map: 'answers', key: 'q1', value: undefined }]);
    expect(draftFieldChanges(maps({}, {}), maps({ q1: '' }, { q1: '' }))).toEqual([]);
    expect(sameDraftValue('answers', [], undefined)).toBe(true);
  });

  it('leaves a map out when asked to (file list while uploads are off)', () => {
    const before = toDraftMaps({ evidenceByQuestion: { q1: [{ storagePath: 'a' }] } });
    const after = toDraftMaps({ evidenceByQuestion: { q1: [] }, comments: { q1: 'x' } });
    expect(draftFieldChanges(before, after, ['answers', 'comments', 'answerProposals'])).toEqual([
      { map: 'comments', key: 'q1', value: 'x' },
    ]);
    expect(draftFieldChanges(before, after).map((c) => c.map)).toEqual(['comments', 'evidenceByQuestion']);
  });

  it('a file row or AI suggestion that only lost fields on the way back is not a change', () => {
    const full = { storagePath: 'portal/a/f.pdf', fileName: 'f.pdf', uploadedBy: 'portal_a', extra: 1 };
    const reduced = { fileName: 'f.pdf', storagePath: 'portal/a/f.pdf' };
    expect(sameDraftValue('evidenceByQuestion', [full], [reduced])).toBe(true);
    expect(sameDraftValue('evidenceByQuestion', [full], [])).toBe(false);
    expect(
      sameDraftValue(
        'answerProposals',
        { status: 'proposed', proposedAnswer: 'Yes', model: 'x' },
        { proposedAnswer: 'Yes', status: 'proposed' },
      ),
    ).toBe(true);
    expect(
      sameDraftValue('answerProposals', { status: 'proposed', proposedAnswer: 'Yes' }, { status: 'confirmed', proposedAnswer: 'Yes' }),
    ).toBe(false);
  });

  it('after a write the baseline holds what was written', () => {
    const base = maps({ q1: 'Yes', q2: 'No' });
    const next = baselineAfterWrite(base, [
      { map: 'answers', key: 'q2', value: undefined },
      { map: 'comments', key: 'q1', value: 'why' },
    ]);
    expect(next.answers).toEqual({ q1: 'Yes' });
    expect(next.comments).toEqual({ q1: 'why' });
    expect(base.answers).toEqual({ q1: 'Yes', q2: 'No' });
  });
});

describe('portal draft: answers saved in another browser are taken in (#436 B8)', () => {
  it("takes a colleague's answer to a question this browser left alone", () => {
    const result = mergeRemoteDraft({
      local: maps({ q1: 'Yes' }),
      baseline: maps({ q1: 'Yes' }),
      remote: maps({ q1: 'Yes', q2: 'No' }, { q2: 'Not in scope' }),
    });
    expect(result.merged.answers).toEqual({ q1: 'Yes', q2: 'No' });
    expect(result.merged.comments).toEqual({ q2: 'Not in scope' });
    expect(result.takenQuestionIds).toEqual(['q2']);
    expect(result.keptQuestionIds).toEqual([]);
    // Nothing is left for this browser to write.
    expect(draftFieldChanges(result.baseline, result.merged)).toEqual([]);
  });

  it('keeps an unsaved answer of this browser and still writes it', () => {
    const result = mergeRemoteDraft({
      local: maps({ q1: 'Yes', q2: 'Partially' }),
      baseline: maps({ q1: 'Yes' }),
      remote: maps({ q1: 'Yes', q2: 'No', q3: 'Yes' }),
    });
    expect(result.merged.answers).toEqual({ q1: 'Yes', q2: 'Partially', q3: 'Yes' });
    expect(result.keptQuestionIds).toEqual(['q2']);
    expect(result.takenQuestionIds).toEqual(['q3']);
    expect(draftFieldChanges(result.baseline, result.merged)).toEqual([
      { map: 'answers', key: 'q2', value: 'Partially' },
    ]);
  });

  it('an answer the colleague cleared is cleared here, unless this browser changed it too', () => {
    const cleared = mergeRemoteDraft({
      local: maps({ q1: 'Yes', q2: 'No' }),
      baseline: maps({ q1: 'Yes', q2: 'No' }),
      remote: maps({ q2: 'No' }),
    });
    expect(cleared.merged.answers).toEqual({ q2: 'No' });
    const both = mergeRemoteDraft({
      local: maps({ q1: 'No' }),
      baseline: maps({ q1: 'Yes' }),
      remote: maps({}),
    });
    expect(both.merged.answers).toEqual({ q1: 'No' });
    expect(both.keptQuestionIds).toEqual(['q1']);
  });

  it('nothing changed elsewhere: nothing is taken and local edits stay', () => {
    const result = mergeRemoteDraft({
      local: maps({ q1: 'No' }),
      baseline: maps({ q1: 'Yes' }),
      remote: maps({ q1: 'Yes' }),
    });
    expect(result.takenQuestionIds).toEqual([]);
    expect(result.merged.answers).toEqual({ q1: 'No' });
    expect(result.baseline.answers).toEqual({ q1: 'Yes' });
  });

  it('both browsers gave the same answer: no conflict and no write', () => {
    const result = mergeRemoteDraft({
      local: maps({ q1: 'Yes' }),
      baseline: maps({}),
      remote: maps({ q1: 'Yes' }),
    });
    expect(result.takenQuestionIds).toEqual([]);
    expect(result.keptQuestionIds).toEqual([]);
    expect(draftFieldChanges(result.baseline, result.merged)).toEqual([]);
  });

  it('both attached files to one question: the list holds both, and is written', () => {
    const f = (name: string) => ({ storagePath: `portal/a/${name}`, fileName: name });
    const result = mergeRemoteDraft({
      local: toDraftMaps({ evidenceByQuestion: { q1: [f('old.pdf'), f('mine.pdf')] } }),
      baseline: toDraftMaps({ evidenceByQuestion: { q1: [f('old.pdf')] } }),
      remote: toDraftMaps({ evidenceByQuestion: { q1: [f('old.pdf'), f('theirs.pdf')] } }),
    });
    const names = (rows: unknown) => (rows as { fileName: string }[]).map((r) => r.fileName);
    expect(names(result.merged.evidenceByQuestion.q1)).toEqual(['old.pdf', 'mine.pdf', 'theirs.pdf']);
    expect(result.takenQuestionIds).toEqual(['q1']);
    const writes = draftFieldChanges(result.baseline, result.merged);
    expect(writes.map((w) => `${w.map}/${w.key}`)).toEqual(['evidenceByQuestion/q1']);
    expect(names(writes[0].value)).toEqual(['old.pdf', 'mine.pdf', 'theirs.pdf']);
  });

  it('one removed a file while the other attached one: both happen', () => {
    const f = (name: string) => ({ storagePath: `portal/a/${name}`, fileName: name });
    const names = (rows: unknown) => (rows as { fileName: string }[]).map((r) => r.fileName);
    const theyRemoved = mergeRemoteDraft({
      local: toDraftMaps({ evidenceByQuestion: { q1: [f('old.pdf'), f('mine.pdf')] } }),
      baseline: toDraftMaps({ evidenceByQuestion: { q1: [f('old.pdf')] } }),
      remote: toDraftMaps({ evidenceByQuestion: { q1: [] } }),
    });
    expect(names(theyRemoved.merged.evidenceByQuestion.q1)).toEqual(['mine.pdf']);
    const iRemoved = mergeRemoteDraft({
      local: toDraftMaps({ evidenceByQuestion: { q1: [] } }),
      baseline: toDraftMaps({ evidenceByQuestion: { q1: [f('old.pdf')] } }),
      remote: toDraftMaps({ evidenceByQuestion: { q1: [f('old.pdf'), f('theirs.pdf')] } }),
    });
    // The file this browser removed stays removed; the colleague's new file is kept.
    expect(names(iRemoved.merged.evidenceByQuestion.q1)).toEqual(['theirs.pdf']);
  });

  it('an entry this browser is saving right now is left alone until a later check', () => {
    // Stored: Yes. This browser sent "No" (not confirmed yet) and then chose "Yes" again.
    const input = {
      local: maps({ q1: 'Yes', q2: 'Yes' }),
      baseline: maps({ q1: 'Yes' }),
      remote: maps({ q1: 'No', q2: 'No' }),
    };
    const during = mergeRemoteDraft({ ...input, skip: (map, key) => map === 'answers' && key === 'q1' });
    expect(during.merged.answers.q1).toBe('Yes');
    expect(during.baseline.answers.q1).toBe('Yes');
    expect(during.takenQuestionIds).toEqual([]);
    expect(during.keptQuestionIds).toEqual(['q2']);
    // Without the exemption the reply would have reverted the person's own answer.
    expect(mergeRemoteDraft(input).merged.answers.q1).toBe('No');
  });

  it('survives odd input: arrays, nulls and an empty key are ignored', () => {
    const result = mergeRemoteDraft({
      local: toDraftMaps({ answers: ['x'] as never }),
      baseline: toDraftMaps(null),
      remote: toDraftMaps({ answers: { '': 'ignored', q1: 'Yes' }, comments: null as never }),
    });
    expect(result.merged.answers).toEqual({ q1: 'Yes' });
  });
});
