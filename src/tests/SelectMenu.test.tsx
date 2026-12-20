import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { SelectMenu } from '../components/ui/SelectMenu';

const OPTIONS = [
  { value: 'all', label: 'Category' },
  { value: 'cloud', label: 'Cloud Services' },
  { value: 'data', label: 'Data Processing' },
  { value: 'saas', label: 'SaaS' },
];

function setup(value = 'all') {
  const onChange = vi.fn();
  render(<SelectMenu aria-label="Category" value={value} onChange={onChange} options={OPTIONS} />);
  return { onChange, button: screen.getByRole('combobox', { name: 'Category' }) };
}

describe('SelectMenu', () => {
  it('shows the current choice and keeps the list closed until asked', () => {
    const { button } = setup('data');
    expect(button).toHaveTextContent('Data Processing');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('opens on click, marks the current option and picks another by click', () => {
    const { button, onChange } = setup('cloud');
    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('option', { name: 'Cloud Services' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(screen.getByRole('option', { name: 'SaaS' }));
    expect(onChange).toHaveBeenCalledWith('saas');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('works from the keyboard: arrows move, Enter picks, Escape closes without a change', () => {
    const { button, onChange } = setup('all');
    fireEvent.keyDown(button, { key: 'ArrowDown' });
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    fireEvent.keyDown(button, { key: 'ArrowDown' });
    fireEvent.keyDown(button, { key: 'ArrowDown' });
    expect(button.getAttribute('aria-activedescendant')).toBe(screen.getByRole('option', { name: 'Data Processing' }).id);
    fireEvent.keyDown(button, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('data');

    fireEvent.keyDown(button, { key: 'ArrowDown' });
    fireEvent.keyDown(button, { key: 'End' });
    fireEvent.keyDown(button, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('jumps to an option when its first letters are typed', () => {
    const { button, onChange } = setup('all');
    fireEvent.keyDown(button, { key: 's' });
    expect(onChange).toHaveBeenCalledWith('saas');
  });

  it('does not report a change when the current option is picked again', () => {
    const { button, onChange } = setup('cloud');
    fireEvent.click(button);
    fireEvent.click(screen.getByRole('option', { name: 'Cloud Services' }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('closes on a press outside and stays shut while disabled', () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <SelectMenu aria-label="Risk" value="all" onChange={onChange} options={OPTIONS} />,
    );
    const button = screen.getByRole('combobox', { name: 'Risk' });
    fireEvent.click(button);
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('listbox')).toBeNull();
    rerender(<SelectMenu aria-label="Risk" value="all" onChange={onChange} options={OPTIONS} disabled />);
    fireEvent.click(button);
    expect(screen.queryByRole('listbox')).toBeNull();
  });
});
