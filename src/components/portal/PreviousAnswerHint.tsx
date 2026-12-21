import { History } from 'lucide-react';
import type { PreviousAnswerSuggestion } from '../../lib/vendor/previousAnswers';

/**
 * "You answered this before" box under a portal question. It only offers; the
 * answer changes when the vendor presses the button.
 */
export function PreviousAnswerHint({
  suggestion,
  dateLabel,
  requesterName,
  onUse,
}: {
  suggestion: PreviousAnswerSuggestion;
  dateLabel: string;
  requesterName?: string;
  onUse: () => void;
}) {
  const answerText = Array.isArray(suggestion.answer) ? suggestion.answer.join(', ') : suggestion.answer;
  return (
    <div
      data-testid="previous-answer-hint"
      className="mt-4 rounded-xl border border-primary/30 bg-primary/5 p-4 text-sm text-slate-200"
    >
      <p className="flex items-center gap-2 font-medium text-white">
        <History className="h-4 w-4 shrink-0" aria-hidden="true" />
        Your earlier answer{dateLabel ? ` (submitted ${dateLabel})` : ''}
      </p>
      <p className="mt-2">
        <span className="text-slate-400">Answer: </span>
        {answerText}
      </p>
      {suggestion.comment && (
        <p className="mt-1 whitespace-pre-wrap break-words">
          <span className="text-slate-400">Your note: </span>
          {suggestion.comment}
        </p>
      )}
      <p className="mt-2 text-xs text-slate-400">
        This is what you last submitted to {requesterName || 'this customer'} for the same question. Use it only if
        it is still true today.
      </p>
      <button
        type="button"
        onClick={onUse}
        className="mt-3 inline-flex min-h-[44px] items-center rounded-lg border border-primary/50 bg-primary/20 px-4 py-2 text-sm font-medium text-white transition hover:bg-primary/30"
      >
        Use this answer
      </button>
    </div>
  );
}
