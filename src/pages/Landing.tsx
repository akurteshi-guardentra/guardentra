import React, { useEffect } from 'react';
import { usePageTitle } from '../lib/pageTitle';
import { Shield, ArrowRight, ClipboardCheck, ClipboardList, Users, CheckCircle2, Building2, ListChecks } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { SUPPORT_EMAIL, SUPPORT_MAILTO } from '../lib/brand';
import { hasPersistedFirebaseSession, resolveSignedInRedirect } from '../lib/sessionRedirect';
import { warmLogin } from '../lib/routePreload';
import { PUBLIC_PACK_DOMAIN_LABELS, SAFE_PACK_BASELINE } from '../lib/vendor/safePackWording';


/** Request a demo goes to the support inbox; sign-in is a separate link. */
const DEMO_MAILTO = `${SUPPORT_MAILTO}?subject=${encodeURIComponent('Demo request')}`;

const WORKFLOW = [
  { icon: Building2, title: 'Intake', desc: 'Add vendors and capture key information and an owner.' },
  { icon: ClipboardList, title: 'Assessment', desc: 'Send a Guardentra assessment pack and collect the vendor’s answers.' },
  { icon: Users, title: 'Review', desc: 'Find gaps in the answers and ask the vendor for clarification.' },
  { icon: CheckCircle2, title: 'Decision', desc: 'Record a clear outcome, residual risk and any conditions.' },
];

const PILLARS = [
  { icon: ListChecks, title: 'One vendor workflow', desc: 'Keep every vendor, assessment and next review date in one place.' },
  { icon: ClipboardCheck, title: 'Answers in context', desc: 'Review each answer next to its question and the gaps found.' },
  { icon: Users, title: 'People make decisions', desc: 'A reviewer records every outcome. Nothing is approved automatically.' },
];

export function Landing() {
  usePageTitle(null);
  const navigate = useNavigate();

  // After first paint: only hydrate Firebase if a persisted session hint exists.
  useEffect(() => {
    if (!hasPersistedFirebaseSession()) return;

    let cancelled = false;
    const run = () => {
      void resolveSignedInRedirect().then((to) => {
        if (!cancelled && to) navigate(to, { replace: true });
      });
    };

    if (typeof requestIdleCallback !== 'undefined') {
      const id = requestIdleCallback(run, { timeout: 2500 });
      return () => {
        cancelled = true;
        cancelIdleCallback(id);
      };
    }

    const t = window.setTimeout(run, 100);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [navigate]);

  return (
    <div className="min-h-screen bg-background text-white overflow-hidden selection:bg-blue-500/30">
      <div className="fixed inset-0 z-0 overflow-hidden pointer-events-none" aria-hidden="true">
        <div className="absolute top-[-10%] left-[-10%] w-[40%] h-[40%] bg-blue-600/10 rounded-full blur-[120px]" />
        <div className="absolute bottom-[-10%] right-[-10%] w-[40%] h-[40%] bg-emerald-600/10 rounded-full blur-[120px]" />
      </div>

      <header className="relative z-50 container mx-auto px-6 py-6 flex flex-wrap justify-between items-center gap-4">
        <div className="flex items-center gap-3">
          <div className="p-2 bg-blue-500/15 rounded-lg border border-blue-500/30">
            <Shield className="h-6 w-6 text-blue-400" aria-hidden="true" />
          </div>
          <span className="text-2xl font-bold font-display tracking-tight">Guardentra</span>
        </div>
        <nav aria-label="Homepage" className="hidden lg:flex items-center gap-10 text-sm font-medium text-slate-300">
          <a href="#workflow" className="hover:text-white">
            How it works
          </a>
          <a href="#packs" className="hover:text-white">
            Assessment packs
          </a>
          <a href={SUPPORT_MAILTO} className="hover:text-white">
            Contact
          </a>
        </nav>
        <div className="flex items-center gap-3">
          <Link
            to="/login"
            className="inline-flex h-11 items-center rounded-lg px-4 text-sm font-semibold text-slate-200 hover:bg-white/5 hover:text-white"
            onPointerEnter={warmLogin}
            onFocus={warmLogin}
          >
            Sign in
          </Link>
          <a
            href={DEMO_MAILTO}
            className="inline-flex h-11 items-center gap-2 rounded-lg bg-primary px-5 text-sm font-semibold text-primary-foreground hover:bg-primary/90"
          >
            Request a demo
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </a>
        </div>
      </header>

      <main className="relative z-10 pt-16 pb-24 md:pt-24">
        <section className="container mx-auto px-6 text-center">
          <div className="animate-landing-fade">
            <p className="inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-blue-500/10 border border-blue-500/25 text-blue-300 text-xs font-semibold uppercase tracking-[0.2em] mb-8">
              Third-party risk reviews
            </p>
            <h1 className="text-5xl sm:text-6xl md:text-8xl font-bold font-display tracking-tight mb-8 leading-[0.95] text-white">
              Vendor risk.
              <br />
              <span className="text-transparent bg-clip-text bg-gradient-to-r from-blue-400 to-emerald-300">
                Clear decisions.
              </span>
            </h1>
            <p className="max-w-3xl mx-auto text-lg md:text-xl text-slate-300 mb-12 leading-relaxed">
              Guardentra is a third-party risk platform helping organizations assess vendors, identify questionnaire
              gaps, and keep people accountable for each decision. {SAFE_PACK_BASELINE}
            </p>
            <div className="flex flex-col sm:flex-row justify-center items-center gap-4">
              <a
                href={DEMO_MAILTO}
                className="inline-flex h-14 items-center gap-3 rounded-xl bg-primary px-8 text-lg font-semibold text-primary-foreground hover:bg-primary/90"
              >
                Request a demo
                <ArrowRight className="h-5 w-5" aria-hidden="true" />
              </a>
              <a
                href="#workflow"
                className="inline-flex h-14 items-center rounded-xl border border-white/20 px-8 text-lg font-semibold text-slate-100 hover:bg-white/5"
              >
                See how it works
              </a>
            </div>
          </div>

          <figure className="mt-20 relative max-w-6xl mx-auto animate-landing-fade-delay">
            <div className="rounded-2xl border border-white/10 bg-card/80 p-2 shadow-[0_24px_80px_-24px_rgba(0,0,0,0.8)]">
              <img
                src="/landing/vendor-queue-preview.webp"
                alt="Guardentra vendor list showing each vendor's risk level, assessment status, owner and next review date"
                width={1120}
                height={673}
                loading="lazy"
                decoding="async"
                className="w-full rounded-xl"
              />
            </div>
            <figcaption className="mt-3 text-right text-xs text-slate-400">
              Product preview · sample data
            </figcaption>
          </figure>
        </section>

        <section id="workflow" className="container mx-auto px-6 py-28">
          <h2 className="text-3xl md:text-5xl font-bold mb-4 tracking-tight text-center">
            From vendor intake to <span className="text-emerald-300">an accountable decision.</span>
          </h2>
          <p className="text-slate-400 max-w-2xl mx-auto text-center text-lg mb-16">
            One workflow for every vendor review, with a person responsible for the outcome.
          </p>
          <ol className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
            {WORKFLOW.map((step, i) => (
              <li key={step.title} className="rounded-2xl border border-white/10 bg-card/70 p-6">
                <div className="mb-5 flex items-center gap-3">
                  <span className="flex h-11 w-11 items-center justify-center rounded-xl border border-blue-500/30 bg-blue-500/10 text-blue-300">
                    <step.icon className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <span className="text-sm font-semibold text-slate-400">Step {i + 1}</span>
                </div>
                <h3 className="text-xl font-bold mb-2">{step.title}</h3>
                <p className="text-sm text-slate-300 leading-relaxed">{step.desc}</p>
              </li>
            ))}
          </ol>
        </section>

        <section className="container mx-auto px-6 pb-28">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {PILLARS.map((item) => (
              <div key={item.title} className="rounded-2xl border border-white/10 bg-card/70 p-8">
                <item.icon className="h-7 w-7 text-blue-400 mb-6" aria-hidden="true" />
                <h3 className="text-2xl font-bold mb-3 tracking-tight">{item.title}</h3>
                <p className="text-slate-300 leading-relaxed text-sm">{item.desc}</p>
              </div>
            ))}
          </div>
        </section>

        <section id="packs" className="border-y border-white/5 bg-white/[0.02] py-16">
          <div className="container mx-auto px-6 text-center">
            <h2 className="text-sm uppercase font-semibold tracking-[0.25em] text-slate-400 mb-4">
              Assessment pack domains
            </h2>
            <p className="max-w-2xl mx-auto text-sm text-slate-400 mb-8">
              {SAFE_PACK_BASELINE} Questionnaires collect vendor answers; they do not certify compliance or map to
              unpublished regulatory catalogs.
            </p>
            <ul className="flex flex-wrap justify-center items-center gap-x-12 gap-y-4">
              {PUBLIC_PACK_DOMAIN_LABELS.map((label) => (
                <li key={label} className="font-display font-bold text-xl tracking-tight uppercase text-slate-300">
                  {label}
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className="container mx-auto px-6 py-28 text-center">
          <div className="rounded-3xl border border-blue-500/20 bg-card/70 px-6 py-16">
            <h2 className="text-3xl md:text-5xl font-bold mb-6">
              See how a vendor review runs from intake to decision.
            </h2>
            <p className="text-slate-300 mb-10 max-w-xl mx-auto">
              Tell us about your vendor reviews and we will walk you through the workflow.
            </p>
            <a
              href={DEMO_MAILTO}
              className="inline-flex h-14 items-center gap-3 rounded-xl bg-primary px-8 text-lg font-semibold text-primary-foreground hover:bg-primary/90"
            >
              Request a demo
              <ArrowRight className="h-5 w-5" aria-hidden="true" />
            </a>
          </div>
        </section>
      </main>

      <footer className="border-t border-white/5 py-10">
        <div className="container mx-auto px-6 text-center text-slate-400 text-sm space-y-2">
          <p>© 2026 Guardentra. All rights reserved.</p>
          <p>
            Support:{' '}
            <a href={SUPPORT_MAILTO} className="text-slate-300 underline-offset-2 hover:text-white hover:underline">
              {SUPPORT_EMAIL}
            </a>
          </p>
        </div>
      </footer>
    </div>
  );
}
