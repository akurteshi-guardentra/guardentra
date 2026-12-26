import { useState } from 'react';
import { Search, Download, Filter, X } from 'lucide-react';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { cn } from '../../lib/utils';
import { VENDOR_CATEGORIES, RISK_LEVELS } from '../../lib/vendor/constants';
import { SelectMenu } from '../ui/SelectMenu';

type VendorsFiltersBarProps = {
  search: string;
  setSearch: (value: string) => void;
  riskFilter: string;
  setRiskFilter: (value: string) => void;
  categoryFilter: string;
  setCategoryFilter: (value: string) => void;
  statusFilter: string;
  setStatusFilter: (value: string) => void;
  ownerFilter: string;
  setOwnerFilter: (value: string) => void;
  showMoreFilters: boolean;
  setShowMoreFilters: (value: boolean | ((prev: boolean) => boolean)) => void;
  owners: string[];
  filteredCount: number;
  totalCount: number;
  clearFilters: () => void;
  onExport: () => void;
};

export function VendorsFiltersBar({
  search,
  setSearch,
  riskFilter,
  setRiskFilter,
  categoryFilter,
  setCategoryFilter,
  statusFilter,
  setStatusFilter,
  ownerFilter,
  setOwnerFilter,
  showMoreFilters,
  setShowMoreFilters,
  owners,
  filteredCount,
  totalCount,
  clearFilters,
  onExport,
}: VendorsFiltersBarProps) {
  // Below lg the filters stack into a tall column, so they stay closed behind one
  // button there and the vendors come first. From lg up they are always shown.
  const [phoneOpen, setPhoneOpen] = useState(false);
  const activeCount = [riskFilter, categoryFilter, statusFilter, ownerFilter].filter((v) => v !== 'all').length;
  return (
    <>
      {/* lg:flex-wrap + shrink-0 on the controls: without them these six items
          shared one non-wrapping row, and between ~1024-1280px the selects were
          squeezed below the width of their own longest option ("Payment
          Processing", "Not Started"), so the labels ran into the neighbouring
          control. Wrapping matches the More Filters row directly below. */}
      <div className="flex flex-col gap-3 border-b border-white/5 p-4 lg:flex-row lg:flex-wrap lg:items-center">
        <div className="flex gap-2 lg:min-w-[12rem] lg:flex-1">
          <div className="relative min-w-0 flex-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search vendors..."
              className="border-white/10 bg-black/20 pl-9 text-white"
            />
          </div>
          <Button
            type="button"
            variant="outline"
            data-testid="vendor-filters-toggle"
            aria-expanded={phoneOpen}
            aria-controls="vendor-filters"
            className={cn(
              'shrink-0 border-white/10 text-slate-300 lg:hidden',
              (phoneOpen || activeCount > 0) && 'border-primary/40 bg-primary/10 text-primary-text'
            )}
            onClick={() => setPhoneOpen((v) => !v)}
          >
            <Filter className="mr-2 h-4 w-4" aria-hidden="true" />
            {activeCount > 0 ? `Filters (${activeCount})` : 'Filters'}
          </Button>
        </div>
        <div id="vendor-filters" className={cn('flex-col gap-3 lg:contents', phoneOpen ? 'flex' : 'hidden')}>
        <SelectMenu
          aria-label="Risk Level"
          className="shrink-0 lg:min-w-[8.5rem]"
          value={riskFilter}
          onChange={setRiskFilter}
          options={[
            { value: 'all', label: 'Risk Level' },
            ...RISK_LEVELS.map((r) => ({ value: r, label: r })),
          ]}
        />
        <SelectMenu
          aria-label="Category"
          className="shrink-0 lg:min-w-[12rem]"
          value={categoryFilter}
          onChange={setCategoryFilter}
          options={[
            { value: 'all', label: 'Category' },
            ...VENDOR_CATEGORIES.map((c) => ({ value: c, label: c })),
          ]}
        />
        <SelectMenu
          aria-label="Status"
          className="shrink-0 lg:min-w-[9.5rem]"
          value={statusFilter}
          onChange={setStatusFilter}
          options={[
            { value: 'all', label: 'Status' },
            ...['Not Started', 'Sent', 'In Progress', 'Under Review', 'Due Soon', 'Overdue', 'Completed'].map(
              (s) => ({ value: s, label: s }),
            ),
          ]}
        />
        <Button
          type="button"
          variant="outline"
          className={cn(
            'shrink-0 border-white/10 text-slate-300',
            showMoreFilters && 'border-primary/40 bg-primary/10 text-primary-text'
          )}
          onClick={() => setShowMoreFilters((v) => !v)}
        >
          <Filter className="mr-2 h-4 w-4" />
          More Filters
        </Button>
        <Button
          type="button"
          variant="outline"
          className="shrink-0 border-white/10 text-slate-300"
          onClick={onExport}
        >
          <Download className="mr-2 h-4 w-4" />
          Export
        </Button>
        {activeCount > 0 && !showMoreFilters && (
          <Button type="button" variant="outline" className="border-white/10 text-slate-300 lg:hidden" onClick={clearFilters}>
            <X className="mr-2 h-4 w-4" aria-hidden="true" />
            Clear filters
          </Button>
        )}
        </div>
      </div>

      {showMoreFilters && (
        <div className={cn('flex-wrap items-center gap-3 border-b border-white/5 px-4 py-3 lg:flex', phoneOpen ? 'flex' : 'hidden')}>
          <SelectMenu
            aria-label="Owner"
            className="min-w-[10rem]"
            value={ownerFilter}
            onChange={setOwnerFilter}
            options={[{ value: 'all', label: 'Owner' }, ...owners.map((o) => ({ value: o, label: o }))]}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="border-white/10"
            onClick={clearFilters}
          >
            <X className="mr-1 h-3.5 w-3.5" />
            Clear filters
          </Button>
          <span className="text-xs text-slate-400" aria-live="polite">
            Showing {filteredCount} of {totalCount}
          </span>
        </div>
      )}
    </>
  );
}
