import React from 'react';
import { Mail, Plus, Upload } from 'lucide-react';
import { Button } from '../ui/button';
import { PageShell } from '../spine/PageShell';

export function VendorsPageHeader({
  dataMode,
  onOpenBulk,
  onOpenAdd,
  onOpenInvite,
  compact = false,
  planLine,
  children,
}: {
  dataMode: 'firestore' | 'local';
  onOpenBulk: () => void;
  onOpenAdd: () => void;
  onOpenInvite?: () => void;
  /**
   * Once the workspace has vendors, the list matters more than the introduction:
   * the intro sentence gives way to the one-line plan meter and the page is set
   * tighter, so more rows fit above the fold on a laptop.
   */
  compact?: boolean;
  /** Plan meter shown in place of the intro sentence when compact. */
  planLine?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <PageShell
      eyebrow="Step 1 of 6 · Add vendor"
      title="Vendors"
      showFastTrack
      fastTrackStage="vendors"
      className={compact ? 'space-y-4' : undefined}
      description={
        compact && !planLine && dataMode !== 'local' ? undefined : (
        <>
          {compact
            ? planLine
            : 'Add the companies you work with, then triage their risk and send them a security assessment.'}
          {dataMode === 'local' ? (
            <span className={`${compact && !planLine ? '' : 'ml-2 '}inline-flex rounded-full border border-amber-500/30 px-2 py-0.5 text-xs font-bold uppercase tracking-wide text-amber-300`}>
              Local store
            </span>
          ) : null}
        </>
        )
      }
      actions={
        <>
          <Button
            variant="outline"
            size="sm"
            className="border-white/10 text-slate-400 hover:bg-white/5"
            onClick={onOpenBulk}
          >
            <Upload className="mr-2 h-3.5 w-3.5" />
            Bulk
          </Button>
          {onOpenInvite ? (
            <Button
              variant="outline"
              size="sm"
              className="border-white/10 text-slate-400 hover:bg-white/5"
              onClick={onOpenInvite}
            >
              <Mail className="mr-2 h-3.5 w-3.5" />
              Invite
            </Button>
          ) : null}
          <Button className="bg-primary text-white hover:bg-primary/90" onClick={onOpenAdd}>
            <Plus className="mr-2 h-4 w-4" />
            Add vendor
          </Button>
        </>
      }
    >
      {children}
    </PageShell>
  );
}

/** Compact horizontal stat strip — not four competing hero cards. */
export function VendorsStatsGrid({
  cards,
}: {
  cards: { label: string; value: number | string; icon: React.ComponentType<{ className?: string }>; tone: string }[];
}) {
  return (
    <section className="flex flex-wrap items-stretch gap-px overflow-hidden rounded-xl border border-white/8 bg-white/5">
      {cards.map((card) => (
        <div
          key={card.label}
          className="flex min-w-[9rem] flex-1 items-center justify-between gap-3 bg-slate-950/60 px-4 py-3"
        >
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase leading-4 tracking-wide text-slate-400">{card.label}</p>
            <p className="mt-1 font-display text-xl font-bold tabular-nums text-slate-100">{card.value}</p>
          </div>
          <card.icon className={card.tone} />
        </div>
      ))}
    </section>
  );
}
