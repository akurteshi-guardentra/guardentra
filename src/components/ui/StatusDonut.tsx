import React from 'react';
import { cn } from '../../lib/utils';

export type DonutPart = { label: string; count: number; /** Text colour class; the segment and its dot take this colour. */ className: string };

/** Space between two segments, in the same unit as the ring length. */
const GAP = 3;

/** Where each segment starts and how long it is, along a ring of `length`. Parts with no count are left out. */
export function donutSegments(parts: DonutPart[], length: number): (DonutPart & { start: number; size: number })[] {
  const shown = parts.filter((p) => p.count > 0);
  const total = shown.reduce((n, p) => n + p.count, 0);
  const gap = shown.length > 1 ? GAP : 0;
  let start = 0;
  return shown.map((part) => {
    const share = (part.count / total) * length;
    const segment = { ...part, start, size: Math.max(1, share - gap) };
    start += share;
    return segment;
  });
}

/**
 * Counts by status as a ring with the total in the middle. Every label and
 * count is also written out in the list beside it, so the ring itself is
 * hidden from screen readers.
 */
export function StatusDonut({ parts, total, totalLabel }: { parts: DonutPart[]; total: number | string; totalLabel: string }) {
  const size = 128;
  const stroke = 14;
  const radius = (size - stroke) / 2;
  const length = 2 * Math.PI * radius;
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-4">
      <div className="relative shrink-0" style={{ width: size, height: size }}>
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90" aria-hidden="true">
          <circle cx={size / 2} cy={size / 2} r={radius} fill="none" strokeWidth={stroke} className="stroke-white/5" />
          {donutSegments(parts, length).map((s) => (
            <circle
              key={s.label}
              data-donut-part={s.label}
              cx={size / 2}
              cy={size / 2}
              r={radius}
              fill="none"
              stroke="currentColor"
              strokeWidth={stroke}
              strokeDasharray={`${s.size} ${length - s.size}`}
              strokeDashoffset={-s.start}
              className={s.className}
            >
              <title>{`${s.label}: ${s.count}`}</title>
            </circle>
          ))}
        </svg>
        <p className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          <span className="font-mono text-3xl font-semibold tabular-nums text-white">{total}</span>
          <span className="text-xs text-slate-400">{totalLabel}</span>
        </p>
      </div>
      <ul className="min-w-36 flex-1 space-y-2 text-sm">
        {parts.map((p) => (
          <li key={p.label} className="flex items-center gap-2">
            <span className={cn('h-2.5 w-2.5 shrink-0 rounded-full bg-current', p.className)} aria-hidden="true" />
            <span className="min-w-0 flex-1 text-slate-300">{p.label}</span>
            <span className="font-mono tabular-nums text-white">{p.count}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
