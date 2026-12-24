import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { BulkImportPanel } from '../components/vendor/BulkImportPanel';
import type { LikelyDuplicate, ParsedBulkVendor } from '../lib/vendor/csvBulk';

const rows: ParsedBulkVendor[] = [
  { name: 'ACME LLC', category: 'SaaS' },
  { name: 'Fresh Co', category: 'SaaS' },
  { name: 'Fresh Co', category: 'SaaS' },
];
const likely: LikelyDuplicate[] = [
  { rowIndex: 0, rowName: 'ACME LLC', matchName: 'Acme Inc.', matchIn: 'register', reason: 'similar_name' },
  { rowIndex: 2, rowName: 'Fresh Co', matchName: 'Fresh Co', matchIn: 'file', reason: 'same_name' },
];

function open(bulkRows: ParsedBulkVendor[], bulkLikely: LikelyDuplicate[]) {
  const importBulkRows = vi.fn();
  render(
    <BulkImportPanel
      bulkFileRef={{ current: null }}
      bulkFileName="vendors.csv"
      bulkRows={bulkRows}
      bulkErrors={[]}
      bulkDupes={[]}
      bulkExisting={[]}
      bulkLikely={bulkLikely}
      bulkMessage=""
      bulkSuccess={false}
      bulkImporting={false}
      bulkDragOver={false}
      setBulkDragOver={() => {}}
      onBulkFile={() => {}}
      importBulkRows={importBulkRows}
      resetBulkState={() => {}}
      closeBulkModal={() => {}}
      downloadVendorCsvTemplate={() => {}}
    />,
  );
  return importBulkRows;
}

describe('vendor import: possible duplicates (#436 B10)', () => {
  it('names each possible duplicate with what it resembles, and the main button leaves them out', () => {
    const importBulkRows = open(rows, likely);
    const box = screen.getByRole('region', { name: 'Possible duplicates' });
    expect(box.textContent).toContain('2 rows look like vendors you already have');
    expect(box.textContent).toContain('ACME LLC: almost the same name as Acme Inc., already on your list');
    expect(box.textContent).toContain('Fresh Co: same name as Fresh Co, an earlier row of this file');
    fireEvent.click(screen.getByRole('button', { name: 'Import 1 new, skip 2' }));
    expect(importBulkRows).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole('button', { name: 'Import all 3, with duplicates' }));
    expect(importBulkRows).toHaveBeenLastCalledWith(false);
  });

  it('shows one plain button and no warning when nothing looks like a duplicate', () => {
    const importBulkRows = open(rows.slice(0, 2), []);
    expect(screen.queryByRole('region', { name: 'Possible duplicates' })).toBeNull();
    expect(screen.queryByRole('button', { name: /with duplicates/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Import 2 vendors' }));
    expect(importBulkRows).toHaveBeenCalledWith(true);
  });

  it('has nothing new to import when every row is a possible duplicate', () => {
    open(rows.slice(0, 1), likely.slice(0, 1));
    expect((screen.getByRole('button', { name: 'Import 0 new, skip 1' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Import all 1, with duplicates' }) as HTMLButtonElement).disabled).toBe(false);
  });
});
