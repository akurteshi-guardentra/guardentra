import React from 'react';
import { cn } from '../../lib/utils';

/** How much of the ring is filled, as a number from 0 to 100; null when there is nothing to show. */
export function ringPercent(value: number | null | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.min(100, Math.max(0, value));
}

/**
 * A ring that fills with a percentage. It is a picture of a number that is
 * also written out as text (inside the ring as `children`, or next to it), so
 * it is hidden from screen readers. The filled part takes the text colour.
 * With no value the ring stays empty.
 */
export function ScoreRing({
  value,
  size = 48,
  stroke = 5,
  className,
  children,
}: {
  value: number | null | undefined;
  size?: number;
  stroke?: number;
  className?: string;
  children?: React.ReactNode;
}) {
  const percent = ringPercent(value);
  const radius = (size - stroke) / 2;
  const length = 2 * Math.PI * radius;
  return (
    <span
      className={cn('relative inline-flex shrink-0 items-center justify-center', className)}
      style={{ width: size, height: size }}
      data-ring-percent={percent ?? ''}
    >
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90" aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={radius} fill="none" strokeWidth={stroke} className="stroke-white/10" />
        {percent !== null && percent > 0 && (
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="currentColor"
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={length}
            strokeDashoffset={length * (1 - percent / 100)}
          />
        )}
      </svg>
      {children !== undefined && <span className="absolute inset-0 flex items-center justify-center">{children}</span>}
    </span>
  );
}
