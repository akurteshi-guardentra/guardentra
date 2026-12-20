import { describe, expect, it } from 'vitest';
import {
  pageSelectionState,
  pruneSelection,
  setPageSelected,
  toggleSelected,
} from '../lib/vendor/vendorSelection';

describe('vendor list selection', () => {
  it('toggles one row without changing the original set', () => {
    const start = new Set(['a']);
    const added = toggleSelected(start, 'b');
    expect([...added].sort()).toEqual(['a', 'b']);
    expect([...toggleSelected(added, 'a')]).toEqual(['b']);
    expect([...start]).toEqual(['a']);
  });

  it('selects and clears only the page in view', () => {
    const start = new Set(['other-page']);
    const all = setPageSelected(start, ['a', 'b'], true);
    expect([...all].sort()).toEqual(['a', 'b', 'other-page']);
    expect([...setPageSelected(all, ['a', 'b'], false)]).toEqual(['other-page']);
  });

  it('reports none, some or all for the page', () => {
    expect(pageSelectionState(new Set(), ['a', 'b'])).toBe('none');
    expect(pageSelectionState(new Set(['a']), ['a', 'b'])).toBe('some');
    expect(pageSelectionState(new Set(['a', 'b', 'c']), ['a', 'b'])).toBe('all');
    expect(pageSelectionState(new Set(['a']), [])).toBe('none');
  });

  it('drops rows that left the list and keeps the same set when nothing left', () => {
    const start = new Set(['a', 'b']);
    expect(pruneSelection(start, ['a', 'b', 'c'])).toBe(start);
    expect([...pruneSelection(start, ['b'])]).toEqual(['b']);
    const empty = new Set<string>();
    expect(pruneSelection(empty, [])).toBe(empty);
  });
});
