import { useMemo, type ReactElement } from 'react';
import { encode } from 'uqr';

/**
 * A QR code drawn in this browser as one SVG path. The value (for two-step
 * sign-in, the person's secret setup key) never leaves the page: no image
 * service is asked to draw it.
 */
export default function QrCode({ value, label }: { value: string; label: string }): ReactElement | null {
  const { size, path } = useMemo(() => {
    const code = encode(value, { ecc: 'M', border: 4 });
    let d = '';
    code.data.forEach((row, y) =>
      row.forEach((dark, x) => {
        if (dark) d += `M${x} ${y}h1v1h-1z`;
      }),
    );
    return { size: code.size, path: d };
  }, [value]);

  return (
    // Always dark on white, also in the dark theme: scanners need that contrast.
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      className="h-48 w-48 rounded-lg bg-white"
    >
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}
