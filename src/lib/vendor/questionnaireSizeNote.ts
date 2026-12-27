/**
 * What the New assessment page says about the length of the questionnaire.
 * "Removed" is said only when questions really were removed.
 */
export function questionnaireSizeNote(input: {
  /** Number of questions of each selected pack on its own. */
  packCounts: number[];
  /** Questions left after duplicates across the packs were removed. */
  merged: number;
  /** Questions the vendor gets, after the limit of the assessment tier. */
  final: number;
  tier?: string | null;
}): { title: string; text: string } {
  const { packCounts, merged, final, tier } = input;
  if (final === 0) return { title: 'Questionnaire size', text: 'Pick at least one assessment pack.' };
  const total = packCounts.reduce((sum, n) => sum + n, 0);
  const vendorGets = `The vendor gets ${final} ${final === 1 ? 'question' : 'questions'}`;
  const limited = tier && merged > final ? ` The ${tier} assessment leaves out ${merged - final}.` : '';
  if (merged < total) {
    return {
      title: 'Duplicate questions removed',
      text: limited
        ? `${vendorGets}. The ${packCounts.length} packs have ${total} in total, ${merged} without duplicates.${limited}`
        : `${vendorGets}, down from ${total} across ${packCounts.length} packs.`,
    };
  }
  return { title: 'Questionnaire size', text: `${vendorGets}.${limited}` };
}
