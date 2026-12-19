/**
 * The one dropdown style for the product. Use on a native <select> so phones keep
 * their own picker; the arrow comes from the `select-chevron` rule in index.css.
 * Add width or margin with cn(SELECT_CLASS, '…').
 */
export const SELECT_CLASS =
  'select-chevron h-10 max-w-full appearance-none rounded-lg border border-white/15 bg-slate-950 pl-3 pr-9 text-sm text-white transition-colors hover:border-white/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text disabled:cursor-not-allowed disabled:opacity-60 [&>option]:bg-slate-950 [&>option]:text-white';
