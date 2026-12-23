import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import React from 'react';
import { SelectMenu } from '../components/ui/SelectMenu';
import { useDialogFocus } from '../lib/useDialogFocus';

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

  it('sends its value with a form and names the list from a <label htmlFor>', () => {
    const submitted: string[] = [];
    function Form() {
      const [value, setValue] = React.useState('cloud');
      return (
        <form
          aria-label="vendor"
          onSubmit={(e) => {
            e.preventDefault();
            submitted.push(String(new FormData(e.currentTarget).get('category')));
          }}
        >
          <label htmlFor="cat">Category</label>
          <SelectMenu id="cat" name="category" value={value} onChange={setValue} options={OPTIONS} />
          <button type="submit">Save</button>
        </form>
      );
    }
    render(<Form />);
    const button = screen.getByLabelText('Category');
    fireEvent.click(button);
    expect(screen.getByRole('listbox', { name: 'Category' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('option', { name: 'SaaS' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(submitted).toEqual(['saas']);
  });

  it('closes only the list on Escape inside a dialog; the next Escape closes the dialog', () => {
    const onClose = vi.fn();
    function Dialog() {
      const ref = React.useRef<HTMLDivElement>(null);
      useDialogFocus(ref, onClose);
      return (
        <div ref={ref} role="dialog" aria-modal="true" aria-label="Add" tabIndex={-1}>
          <SelectMenu aria-label="Category" value="all" onChange={() => {}} options={OPTIONS} />
        </div>
      );
    }
    render(<Dialog />);
    const button = screen.getByRole('combobox', { name: 'Category' });
    button.focus();
    fireEvent.click(button);
    fireEvent.keyDown(button, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(button, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('SelectMenu placement on a phone', () => {
  it('opens upward when the taller phone rows do not fit below the button', () => {
    const width = window.innerWidth;
    const height = window.innerHeight;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      top: 600, bottom: 644, left: 20, right: 370, width: 350, height: 44, x: 20, y: 600, toJSON: () => ({}),
    } as DOMRect);
    try {
      // Four rows of 44 px need 186 px; 148 px are free below (they fitted at 36 px a row).
      const { button } = setup('all');
      fireEvent.click(button);
      const list = screen.getByRole('listbox');
      expect(list.style.bottom).toBe('204px');
      expect(list.style.top).toBe('');
    } finally {
      rect.mockRestore();
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
    }
  });
});
