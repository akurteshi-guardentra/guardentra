import React, { useRef } from 'react';
import { Download, Upload, X } from 'lucide-react';
import { Button } from '../ui/button';
import { cn } from '../../lib/utils';
import { DUPLICATE_REASON_TEXT, type LikelyDuplicate, type ParsedBulkVendor } from '../../lib/vendor/csvBulk';
import { useDialogFocus } from '../../lib/useDialogFocus';

type BulkImportPanelProps = {
  bulkFileRef: React.RefObject<HTMLInputElement | null>;
  bulkFileName: string;
  bulkRows: ParsedBulkVendor[];
  bulkErrors: string[];
  bulkDupes: string[];
  bulkExisting: string[];
  /** Rows that look like a vendor already on the list or like an earlier row of the file. */
  bulkLikely?: LikelyDuplicate[];
  bulkMessage: string;
  bulkSuccess: boolean;
  bulkImporting: boolean;
  bulkDragOver: boolean;
  setBulkDragOver: (value: boolean) => void;
  onBulkFile: (file: File) => void | Promise<void>;
  importBulkRows: (skipExisting: boolean) => void | Promise<void>;
  resetBulkState: () => void;
  closeBulkModal: () => void;
  downloadVendorCsvTemplate: () => void;
};

export function BulkImportPanel({
  bulkFileRef,
  bulkFileName,
  bulkRows,
  bulkErrors,
  bulkDupes,
  bulkExisting,
  bulkLikely = [],
  bulkMessage,
  bulkSuccess,
  bulkImporting,
  bulkDragOver,
  setBulkDragOver,
  onBulkFile,
  importBulkRows,
  resetBulkState,
  closeBulkModal,
  downloadVendorCsvTemplate,
}: BulkImportPanelProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  // Escape closes the panel, except while an import is running.
  useDialogFocus(panelRef, () => {
    if (!bulkImporting) closeBulkModal();
  });
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !bulkImporting) closeBulkModal();
      }}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="bulk-upload-title"
        className="w-full max-w-xl space-y-4 rounded-xl border border-white/10 bg-slate-900 p-6 shadow-xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="bulk-upload-title" className="text-lg font-semibold text-white">Bulk upload vendors</h2>
            <p className="mt-1 text-sm text-slate-400">
              1) Download template → 2) Fill &amp; save as CSV → 3) Choose file → 4) Import
            </p>
          </div>
          <button
            type="button"
            className="rounded-md p-1 text-slate-400 hover:bg-white/5 hover:text-white"
            aria-label="Close bulk upload"
            disabled={bulkImporting}
            onClick={closeBulkModal}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            className="border-white/10"
            disabled={bulkImporting}
            onClick={() => downloadVendorCsvTemplate()}
          >
            <Download className="mr-2 h-4 w-4" /> Download template
          </Button>
          <Button
            type="button"
            className="bg-primary text-white hover:bg-primary/90"
            disabled={bulkImporting}
            onClick={() => bulkFileRef.current?.click()}
          >
            <Upload className="mr-2 h-4 w-4" /> Choose CSV
          </Button>
          <input
            ref={bulkFileRef}
            type="file"
            accept=".csv,text/csv,text/plain,.txt"
            className="hidden"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void onBulkFile(f);
              e.target.value = '';
            }}
          />
        </div>

        <div
          className={cn(
            'rounded-lg border border-dashed px-4 py-6 text-center transition-colors',
            bulkDragOver ? 'border-primary bg-primary/10' : 'border-white/15 bg-white/[0.02]',
            bulkImporting && 'pointer-events-none opacity-60'
          )}
          onDragOver={(e) => {
            e.preventDefault();
            setBulkDragOver(true);
          }}
          onDragLeave={() => setBulkDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setBulkDragOver(false);
            const f = e.dataTransfer.files?.[0];
            if (f) void onBulkFile(f);
          }}
        >
          <p className="text-sm text-slate-300">
            {bulkFileName ? (
              <>
                Selected: <span className="font-medium text-white">{bulkFileName}</span>
              </>
            ) : (
              'Drop a .csv file here, or use Choose CSV'
            )}
          </p>
          <p className="mt-1 text-xs text-slate-400">
            Columns: name, category, criticality, primaryContactName, primaryContactEmail
          </p>
        </div>

        {bulkErrors.length > 0 && (
          <div className="max-h-28 overflow-y-auto rounded-lg bg-rose-500/10 p-3 text-xs text-rose-300">
            {bulkErrors.map((e) => (
              <div key={e}>{e}</div>
            ))}
          </div>
        )}
        {bulkLikely.length > 0 && !bulkSuccess && (
          <div
            className="rounded-lg bg-amber-500/10 p-3 text-xs text-amber-100"
            role="region"
            aria-label="Possible duplicates"
            data-testid="bulk-import-duplicates"
          >
            <p className="font-medium text-amber-200">
              {bulkLikely.length === 1
                ? '1 row looks like a vendor you already have'
                : `${bulkLikely.length} rows look like vendors you already have`}
            </p>
            <ul className="mt-1.5 max-h-28 space-y-1 overflow-y-auto">
              {bulkLikely.map((d) => (
                <li key={d.rowIndex}>
                  <span className="text-white">{d.rowName}</span>: {DUPLICATE_REASON_TEXT[d.reason]} as{' '}
                  <span className="text-white">{d.matchName}</span>
                  {d.matchIn === 'file' ? ', an earlier row of this file' : ', already on your list'}
                </li>
              ))}
            </ul>
            <p className="mt-1.5 text-amber-200/90">
              They are left out unless you choose to import everything.
            </p>
          </div>
        )}

        {bulkRows.length > 0 && !bulkSuccess && (
          <div className="space-y-2">
            <p className="text-sm text-slate-300">
              {bulkRows.length} valid row(s) ready to import
              {bulkErrors.length ? ` · ${bulkErrors.length} row(s) skipped with errors` : ''}.
            </p>
            <div className="max-h-36 overflow-auto rounded-lg border border-white/10">
              <table className="w-full text-left text-xs text-slate-300">
                <thead className="sticky top-0 bg-slate-950 text-slate-400">
                  <tr>
                    <th className="px-3 py-2 font-medium">Name</th>
                    <th className="px-3 py-2 font-medium">Category</th>
                    <th className="px-3 py-2 font-medium">Risk</th>
                  </tr>
                </thead>
                <tbody>
                  {bulkRows.slice(0, 8).map((row, idx) => (
                    <tr key={`${row.name}-${idx}`} className="border-t border-white/5">
                      <td className="px-3 py-1.5 text-white">{row.name}</td>
                      <td className="px-3 py-1.5">{row.category}</td>
                      <td className="px-3 py-1.5">{row.criticality || 'Medium'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {bulkRows.length > 8 && (
                <p className="border-t border-white/5 px-3 py-1.5 text-xs text-slate-400">
                  +{bulkRows.length - 8} more row(s)
                </p>
              )}
            </div>
          </div>
        )}

        {bulkMessage && (
          <p
            className={cn(
              'rounded-lg px-3 py-2 text-sm',
              bulkSuccess
                ? 'bg-emerald-500/10 text-emerald-200'
                : 'bg-white/5 text-slate-200'
            )}
          >
            {bulkMessage}
          </p>
        )}

        <div className="flex flex-wrap justify-end gap-2 pt-1">
          {bulkSuccess ? (
            <>
              <Button
                type="button"
                variant="outline"
                className="border-white/10"
                onClick={() => {
                  resetBulkState();
                  bulkFileRef.current?.click();
                }}
              >
                Upload another
              </Button>
              <Button
                type="button"
                className="bg-primary text-white hover:bg-primary/90"
                onClick={closeBulkModal}
              >
                Done
              </Button>
            </>
          ) : (
            <>
              <Button
                type="button"
                variant="outline"
                className="border-white/10"
                disabled={bulkImporting}
                onClick={closeBulkModal}
              >
                Cancel
              </Button>
              {bulkLikely.length > 0 && (
                <Button
                  type="button"
                  variant="outline"
                  className="border-white/10"
                  disabled={!bulkRows.length || bulkImporting}
                  title="Import every valid row, including the possible duplicates"
                  onClick={() => void importBulkRows(false)}
                >
                  {bulkImporting ? 'Importing…' : `Import all ${bulkRows.length}, with duplicates`}
                </Button>
              )}
              <Button
                type="button"
                className="bg-primary text-white hover:bg-primary/90"
                disabled={!bulkRows.length || bulkImporting || bulkRows.length === bulkLikely.length}
                title={!bulkRows.length ? 'Choose a CSV with at least one valid row first' : undefined}
                onClick={() => void importBulkRows(true)}
              >
                {bulkImporting
                  ? 'Importing…'
                  : bulkLikely.length > 0
                    ? `Import ${bulkRows.length - bulkLikely.length} new, skip ${bulkLikely.length}`
                    : `Import ${bulkRows.length} ${bulkRows.length === 1 ? 'vendor' : 'vendors'}`}
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
