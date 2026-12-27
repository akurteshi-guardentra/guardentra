import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { StatusDonut, donutSegments } from '../components/ui/StatusDonut';

const part = (label: string, count: number) => ({ label, count, className: 'text-sky-500' });

describe('StatusDonut', () => {
  it('gives each status its share of the ring, in order, without overlap', () => {
    const [a, b] = donutSegments([part('Sent', 1), part('None', 0), part('Completed', 3)], 100);
    expect(a).toMatchObject({ label: 'Sent', start: 0, size: 22 });
    expect(b).toMatchObject({ label: 'Completed', start: 25, size: 72 });
  });

  it('draws one status as a full ring and nothing for no counts', () => {
    expect(donutSegments([part('Sent', 4)], 100)[0].size).toBe(100);
    expect(donutSegments([part('Sent', 0)], 100)).toEqual([]);
  });

  it('writes the total and every count as text', () => {
    render(<StatusDonut parts={[part('Sent', 2), part('Completed', 5)]} total={7} totalLabel="in total" />);
    expect(screen.getByText('7')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Sent2', 'Completed5']);
  });
});
