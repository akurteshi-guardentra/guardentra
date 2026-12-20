import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import { GUIDE_SEEN_KEY, useFirstVisitGuide } from '../lib/firstVisitGuide';

function Host({ open }: { open: () => void }) {
  useFirstVisitGuide(open);
  return null;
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

  it('opens once, two seconds after the first visit, and remembers it', () => {
    const open = vi.fn();
    render(<Host open={open} />);
    act(() => void vi.advanceTimersByTime(1999));
    expect(open).not.toHaveBeenCalled();
    expect(localStorage.getItem(GUIDE_SEEN_KEY)).toBeNull();
    act(() => void vi.advanceTimersByTime(1));
    expect(open).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(GUIDE_SEEN_KEY)).toBe('true');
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

  it('waits while a dialog is open and opens after it closes', () => {
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    document.body.appendChild(dialog);
    const open = vi.fn();
    render(<Host open={open} />);
    act(() => void vi.advanceTimersByTime(8000));
    expect(open).not.toHaveBeenCalled();
    expect(localStorage.getItem(GUIDE_SEEN_KEY)).toBeNull();
    dialog.remove();
    act(() => void vi.advanceTimersByTime(1000));
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('does not open after the page is left', () => {
    const open = vi.fn();
    const view = render(<Host open={open} />);
    view.unmount();
    act(() => void vi.advanceTimersByTime(5000));
    expect(open).not.toHaveBeenCalled();
    expect(localStorage.getItem(GUIDE_SEEN_KEY)).toBeNull();
  });
});
