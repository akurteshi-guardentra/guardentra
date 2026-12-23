import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { ScoreRing, ringPercent } from '../components/ui/ScoreRing';

describe('ScoreRing', () => {
  it('keeps the value between 0 and 100 and treats a missing value as nothing to draw', () => {
    expect(ringPercent(64)).toBe(64);
    expect(ringPercent(140)).toBe(100);
    expect(ringPercent(-5)).toBe(0);
    expect(ringPercent(null)).toBeNull();
    expect(ringPercent(undefined)).toBeNull();
    expect(ringPercent(Number.NaN)).toBeNull();
  });

  it('fills the ring in proportion to the value', () => {
    const { container } = render(<ScoreRing value={25} size={48} stroke={8} />);
    const circles = container.querySelectorAll('circle');
    expect(circles).toHaveLength(2);
    const length = 2 * Math.PI * 20;
    expect(Number(circles[1].getAttribute('stroke-dasharray'))).toBeCloseTo(length);
    expect(Number(circles[1].getAttribute('stroke-dashoffset'))).toBeCloseTo(length * 0.75);
  });

  it('draws only the empty track for no value and for zero', () => {
    for (const value of [null, 0]) {
      const { container, unmount } = render(<ScoreRing value={value} />);
      expect(container.querySelectorAll('circle')).toHaveLength(1);
      unmount();
    }
  });

  it('hides the picture from screen readers and keeps the written number readable', () => {
    const { container, getByText } = render(
      <ScoreRing value={64}>
        <p>64%</p>
      </ScoreRing>,
    );
    expect(container.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(getByText('64%')).toBeInTheDocument();
  });
});
