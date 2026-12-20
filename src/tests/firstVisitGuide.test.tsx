import React, { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import { GUIDE_SEEN_KEY, useFirstVisitGuide } from '../lib/firstVisitGuide';

function Host({ open, isOpen = false }: { open: () => void; isOpen?: boolean }) {
  useFirstVisitGuide(isOpen, open);
  return null;
}

function addDialog(role = 'dialog') {
  const dialog = document.createElement('div');
  dialog.setAttribute('role', role);
  document.body.appendChild(dialog);
  return dialog;
}

describe('first-visit quick guide', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
  });
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  it('opens once, two seconds after the first visit, and marks the visit at load', () => {
    const open = vi.fn();
    render(<Host open={open} />);
    expect(localStorage.getItem(GUIDE_SEEN_KEY)).toBe('true');
    act(() => void vi.advanceTimersByTime(1999));
    expect(open).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(1));
    expect(open).toHaveBeenCalledTimes(1);
    act(() => void vi.advanceTimersByTime(10000));
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('does not open for someone who has seen it', () => {
    localStorage.setItem(GUIDE_SEEN_KEY, 'true');
    const open = vi.fn();
    render(<Host open={open} />);
    act(() => void vi.advanceTimersByTime(10000));
    expect(open).not.toHaveBeenCalled();
  });

  it.each(['dialog', 'alertdialog'])('waits while a %s is open and opens after it closes', (role) => {
    const dialog = addDialog(role);
    const open = vi.fn();
    render(<Host open={open} />);
    act(() => void vi.advanceTimersByTime(8000));
    expect(open).not.toHaveBeenCalled();
    dialog.remove();
    act(() => void vi.advanceTimersByTime(1000));
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('does not open again when the person opened the guide themselves first', () => {
    const open = vi.fn();
    const view = render(<Host open={open} />);
    // The person presses the guide button after one second: the guide is itself a dialog.
    act(() => void vi.advanceTimersByTime(1000));
    const guide = addDialog();
    view.rerender(<Host open={open} isOpen />);
    act(() => void vi.advanceTimersByTime(3000));
    guide.remove();
    view.rerender(<Host open={open} />);
    act(() => void vi.advanceTimersByTime(10000));
    expect(open).not.toHaveBeenCalled();
  });

  it('opens exactly once under StrictMode', () => {
    const open = vi.fn();
    render(
      <StrictMode>
        <Host open={open} />
      </StrictMode>,
    );
    act(() => void vi.advanceTimersByTime(10000));
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('does not open after the page is left, also while waiting for a dialog', () => {
    addDialog();
    const open = vi.fn();
    const view = render(<Host open={open} />);
    act(() => void vi.advanceTimersByTime(3000));
    view.unmount();
    document.body.innerHTML = '';
    act(() => void vi.advanceTimersByTime(5000));
    expect(open).not.toHaveBeenCalled();
  });
});
