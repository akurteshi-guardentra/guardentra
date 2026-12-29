import React, { useEffect, useState } from 'react';
import { Building2, Database, KeyRound, LifeBuoy, Shield, Siren, type LucideIcon } from 'lucide-react';
import { safeOrgLogoPath } from '../../lib/orgLogo';
import { cn } from '../../lib/utils';
import type { QuestionCategory } from '../../lib/vendor/types';

export type PortalBranding = {
  requesterOrgName: string;
  requesterLogoUrl: string | null;
};

/** One icon and colour per topic, the same on every vendor page. The topic name always stands next to it. */
export const PORTAL_TOPIC_STYLE: Record<QuestionCategory, { icon: LucideIcon; tone: string }> = {
  'Company Profile': { icon: Building2, tone: 'border-blue-400/40 bg-blue-500/15 text-blue-300' },
  'Access Control': { icon: KeyRound, tone: 'border-sky-400/40 bg-sky-500/15 text-sky-300' },
  'Data Protection': { icon: Database, tone: 'border-cyan-400/40 bg-cyan-500/15 text-cyan-300' },
  'Incident Response': { icon: Siren, tone: 'border-teal-400/40 bg-teal-500/15 text-teal-300' },
  'Business Continuity': { icon: LifeBuoy, tone: 'border-emerald-400/40 bg-emerald-500/15 text-emerald-300' },
};

export const PORTAL_GRADIENT_TEXT = 'bg-gradient-to-r from-blue-400 to-emerald-300 bg-clip-text text-transparent';
export const PORTAL_GRADIENT_BAR = 'bg-gradient-to-r from-blue-500 to-emerald-400';

export function PortalTopicIcon({ category, className }: { category: QuestionCategory; className?: string }) {
  const style = PORTAL_TOPIC_STYLE[category];
  if (!style) return null;
  return (
    <span className={cn('flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border', style.tone, className)}>
      <style.icon className="h-4 w-4" aria-hidden="true" />
    </span>
  );
}

export function PortalBrandMark({ branding, subtitle }: { branding: PortalBranding; subtitle?: string }) {
  // Only a logo served by this site is ever loaded in the vendor's browser (#359).
  const logoUrl = safeOrgLogoPath(branding.requesterLogoUrl);
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [logoUrl]);
  return (
    <div className="flex min-w-0 items-center gap-3">
      <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-primary/30 bg-primary/10">
        {logoUrl && !failed ? (
          <img
            src={logoUrl}
            alt=""
            data-testid="portal-requester-logo"
            className="h-full w-full object-contain"
            onError={() => setFailed(true)}
          />
        ) : (
          <Shield className="h-5 w-5 text-primary-text" aria-hidden="true" />
        )}
      </div>
      <div className="min-w-0">
        <p className="break-words font-semibold text-white max-sm:line-clamp-2 max-sm:text-sm">{branding.requesterOrgName}</p>
        <p className="text-xs text-slate-400 max-sm:line-clamp-2">{subtitle || 'Vendor security assessment'}</p>
      </div>
    </div>
  );
}

/** Soft blue and green light behind every vendor page, as on the public home page. */
export function PortalGlow() {
  return (
    <div className="pointer-events-none absolute inset-x-0 top-0 h-[900px] max-h-full overflow-hidden" aria-hidden="true">
      <div className="absolute -left-40 -top-40 h-[520px] w-[520px] rounded-full bg-blue-600/25 blur-[140px]" />
      <div className="absolute -right-40 top-24 h-[520px] w-[520px] rounded-full bg-emerald-500/15 blur-[140px]" />
    </div>
  );
}

/** Frame of the pages around the questions: start, receipt, closed and link problems. */
export function PortalPage({
  branding,
  children,
  footer,
}: {
  /** Left out when the link did not open, because the sender is not known then. */
  branding?: PortalBranding;
  children: React.ReactNode;
  /** Shown in place of "Powered by Guardentra". */
  footer?: React.ReactNode;
}) {
  return (
    <div className="relative flex min-h-screen flex-col overflow-hidden bg-background text-slate-100">
      <PortalGlow />
      <header className="relative px-4 py-5 sm:px-6">
        <div className="mx-auto max-w-5xl">
          {branding ? (
            <PortalBrandMark branding={branding} subtitle="Vendor questionnaire" />
          ) : (
            <div className="flex items-center gap-3">
              <span className="flex h-10 w-10 items-center justify-center rounded-lg border border-primary/30 bg-primary/10">
                <Shield className="h-5 w-5 text-primary-text" aria-hidden="true" />
              </span>
              <span className="font-display text-lg font-bold text-white">Guardentra</span>
            </div>
          )}
        </div>
      </header>
      <main className="relative flex flex-1 flex-col justify-center px-4 py-6 sm:px-6 sm:py-10">{children}</main>
      <footer className="relative flex flex-wrap items-center justify-center gap-x-4 px-4 py-5 text-sm text-slate-400">
        {footer ?? (branding && <span>Powered by Guardentra</span>)}
      </footer>
    </div>
  );
}

const MESSAGE_TONE = {
  success: 'border-emerald-400/40 bg-emerald-500/15 text-emerald-300',
  info: 'border-blue-400/40 bg-blue-500/15 text-blue-300',
  warning: 'border-amber-400/40 bg-amber-500/15 text-amber-300',
  danger: 'border-rose-400/40 bg-rose-500/15 text-rose-300',
} as const;

/** One centred message with an icon, a short heading and what to do next. */
export function PortalMessageCard({
  icon: Icon,
  tone,
  title,
  titleTestId,
  children,
}: {
  icon: LucideIcon;
  tone: keyof typeof MESSAGE_TONE;
  title: string;
  titleTestId?: string;
  children: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        'mx-auto w-full max-w-xl rounded-2xl p-px',
        tone === 'success'
          ? 'bg-gradient-to-br from-blue-500/60 via-white/10 to-emerald-400/60 shadow-[0_24px_100px_-20px_rgba(37,99,235,0.45)]'
          : 'bg-white/10',
      )}
    >
      <div className="rounded-[15px] bg-card px-5 py-8 text-center sm:px-10 sm:py-10">
        <span className={cn('mx-auto flex h-16 w-16 items-center justify-center rounded-2xl border', MESSAGE_TONE[tone])}>
          <Icon className="h-8 w-8" aria-hidden="true" />
        </span>
        <h1
          className={cn(
            'mt-6 text-balance font-display text-3xl font-bold tracking-tight sm:text-4xl',
            tone === 'success' ? cn(PORTAL_GRADIENT_TEXT, 'pb-1') : 'text-white',
          )}
          data-testid={titleTestId}
        >
          {title}
        </h1>
        {children}
      </div>
    </div>
  );
}
