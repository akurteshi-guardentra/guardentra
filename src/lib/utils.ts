import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * A table's action cell that stays at the right edge while the other columns
 * scroll under it. It is opaque, so it repeats the row's tint itself: the list
 * panel's own shade, then the hover shade of its `group` row. A selected row
 * adds its shade with an `after:` class.
 */
export const PINNED_ACTION_CELL =
  "isolate sticky right-0 border-l border-white/5 bg-background px-4 py-3 text-right " +
  "before:pointer-events-none before:absolute before:inset-0 before:-z-10 before:bg-slate-900/40 " +
  "after:pointer-events-none after:absolute after:inset-0 after:-z-10 group-hover:after:bg-white/[0.03]";
