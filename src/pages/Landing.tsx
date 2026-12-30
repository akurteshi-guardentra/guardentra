import React, { useEffect } from 'react';
import { usePageTitle } from '../lib/pageTitle';
import { FREE_PLAN, PLANS } from '../lib/plans';
import { PRICING_PLANS } from '../lib/pricingPlans';
import { ArrowRight, Building2, CheckCircle2, ChevronDown, ClipboardList, Code2, HeartPulse, Landmark, Users } from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { DEMO_MAILTO, PublicFooter, PublicHeader } from '../components/public/PublicChrome';
import { BRAND_SLOGAN } from '../lib/brand';
import { hasPersistedFirebaseSession, resolveSignedInRedirect } from '../lib/sessionRedirect';
import { PUBLIC_PACK_DOMAIN_LABELS, SAFE_PACK_BASELINE } from '../lib/vendor/safePackWording';
import { LANDING_FAQ } from '../lib/landingFaq';
import { LANDING_COMPARE, LANDING_COMPARE_MANUAL_LABEL, LANDING_COMPARE_PRODUCT_LABEL } from '../lib/landingCompare';


// The steps run from blue to green, like the headline.
const WORKFLOW = [
  { icon: Building2, tone: 'border-blue-400/40 bg-blue-500/15 text-blue-300', bar: 'from-blue-500 to-blue-400', title: 'Intake', desc: 'Add vendors and capture key information and an owner.' },
  { icon: ClipboardList, tone: 'border-sky-400/40 bg-sky-500/15 text-sky-300', bar: 'from-blue-400 to-sky-400', title: 'Assessment', desc: 'Send a Guardentra assessment pack and collect the vendor’s answers.' },
  { icon: Users, tone: 'border-teal-400/40 bg-teal-500/15 text-teal-300', bar: 'from-sky-400 to-teal-400', title: 'Review', desc: 'Find gaps in the answers and ask the vendor for clarification.' },
  { icon: CheckCircle2, tone: 'border-emerald-400/40 bg-emerald-500/15 text-emerald-300', bar: 'from-teal-400 to-emerald-400', title: 'Decision', desc: 'Record a clear outcome, residual risk and any conditions.' },
];

const priceOf = (id: 'starter' | 'professional') => PRICING_PLANS.find((p) => p.id === id)!.price.monthly;
const STARTER_PRICE = priceOf('starter');
const PROFESSIONAL_PRICE = priceOf('professional');

const AUDIENCES = [
  {
    icon: HeartPulse,
    tone: 'border-blue-400/40 bg-blue-500/15 text-blue-300',
    title: 'Healthcare',
    desc: 'Review vendors that handle patient data with a HIPAA-labelled assessment pack and keep each decision on record.',
  },
  {
    icon: Landmark,
    tone: 'border-teal-400/40 bg-teal-500/15 text-teal-300',
    title: 'Fintech',
    desc: 'Assess payment and data vendors with SOC 2- and PCI DSS-labelled packs before you onboard them.',
  },
  {
    icon: Code2,
    tone: 'border-emerald-400/40 bg-emerald-500/15 text-emerald-300',
    title: 'Software companies',
    desc: 'Answer enterprise customers who ask how you vet your own suppliers, with a review trail for every vendor.',
  },
];

export function Landing() {
  usePageTitle(null);
  const navigate = useNavigate();
  const { hash } = useLocation();

  // Header links arrive as /#section, also from other public pages: scroll there once rendered.
  useEffect(() => {
    if (!hash) return;
    document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'start' });
  }, [hash]);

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
    <div className="relative min-h-screen bg-background text-white overflow-hidden selection:bg-blue-500/30">
      <div className="pointer-events-none absolute inset-x-0 top-0 h-[1100px] overflow-hidden" aria-hidden="true">
        <div className="absolute -left-40 -top-40 h-[620px] w-[620px] rounded-full bg-blue-600/25 blur-[140px]" />
        <div className="absolute -right-40 top-48 h-[620px] w-[620px] rounded-full bg-emerald-500/15 blur-[140px]" />
      </div>

      <PublicHeader />

      <main className="relative z-10 pt-16 pb-24 md:pt-24">
        <section className="container mx-auto px-6 text-center">
          <div className="animate-landing-fade">
            <p className="mb-6 text-xs font-semibold uppercase tracking-[0.16em] text-emerald-300 sm:text-sm sm:tracking-[0.2em] md:text-base">
              {BRAND_SLOGAN}
            </p>
            <h1 className="text-[2.6rem] sm:text-6xl md:text-8xl font-bold font-display tracking-tight mb-8 leading-[0.95] text-white">
              Vendor risk.
              <br />
              <span className="bg-gradient-to-r from-blue-400 to-emerald-300 bg-clip-text text-transparent">
                Clear decisions.
              </span>
            </h1>
            <p className="mx-auto mb-10 max-w-xl text-balance text-lg leading-relaxed text-slate-300 md:text-xl">
              Send a security questionnaire, review the answers and record your decision.
            </p>
            <div className="flex flex-col sm:flex-row justify-center items-center gap-4">
              <Link
                to="/login?signup=1"
                className="inline-flex h-14 items-center gap-3 rounded-xl bg-primary px-8 text-lg font-semibold text-primary-foreground hover:bg-primary/90"
              >
                Start free
                <ArrowRight className="h-5 w-5" aria-hidden="true" />
              </Link>
              <Link
                to="/pricing"
                className="inline-flex h-14 items-center rounded-xl border border-white/20 px-8 text-lg font-semibold text-slate-100 hover:bg-white/5"
              >
                See pricing
              </Link>
            </div>
            <p className="mt-5 text-sm text-slate-300">
              Free for up to {FREE_PLAN.vendorCap} vendors. No card needed.{' '}
              <a href={DEMO_MAILTO} className="whitespace-nowrap text-primary-text underline underline-offset-2 hover:text-white">
                Request a demo
              </a>
            </p>
          </div>

          <figure className="mt-16 relative max-w-6xl mx-auto animate-landing-fade-delay">
            <div className="rounded-2xl bg-gradient-to-br from-blue-500/60 via-white/10 to-emerald-400/60 p-px shadow-[0_24px_100px_-20px_rgba(37,99,235,0.45)]">
              <img
                src="/landing/vendor-queue-preview.webp"
                alt="Guardentra vendor list showing each vendor's risk level, assessment status, owner and next review date"
                width={1120}
                height={673}
                loading="lazy"
                decoding="async"
                className="w-full rounded-[15px]"
              />
            </div>
            <figcaption className="mt-3 text-right text-xs text-slate-400">
              Product preview · sample data
            </figcaption>
          </figure>
        </section>

        <section id="workflow" className="container mx-auto px-6 py-28">
          <h2 className="text-3xl md:text-5xl font-bold mb-4 tracking-tight text-center">
            How a <span className="text-emerald-300">vendor review</span> works
          </h2>
          <p className="text-slate-400 max-w-2xl mx-auto text-center text-lg mb-16">
            Four steps. A person on your team makes the decision.
          </p>
          <ol className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
            {WORKFLOW.map((step, i) => (
              <li key={step.title} className="relative overflow-hidden rounded-2xl border border-white/10 bg-card/70 p-6">
                <span className={`absolute inset-x-0 top-0 h-1 bg-gradient-to-r ${step.bar}`} aria-hidden="true" />
                <div className="mb-5 flex items-center gap-3">
                  <span className={`flex h-11 w-11 items-center justify-center rounded-xl border ${step.tone}`}>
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

        <section id="compare" className="container mx-auto max-w-5xl px-6 pb-28" aria-labelledby="compare-heading">
          <h2 id="compare-heading" className="text-3xl md:text-5xl font-bold mb-4 tracking-tight text-center">
            The same review, <span className="text-emerald-300">without the spreadsheet</span>
          </h2>
          <p className="text-slate-400 max-w-2xl mx-auto text-center text-lg mb-12">
            What changes at each step when vendor reviews move out of spreadsheets and email.
          </p>
          {/* A real table from md up. On a phone each row becomes a card and each cell carries its
              column name, so nothing has to scroll sideways. The explicit roles keep it a table
              for screen readers there, where display:block would otherwise drop that. */}
          <table role="table" className="block w-full text-left md:table md:overflow-hidden md:rounded-2xl md:border md:border-white/10 md:bg-card/70">
            <thead role="rowgroup" className="sr-only md:not-sr-only md:table-header-group">
              <tr role="row" className="md:border-b md:border-white/10">
                <th role="columnheader" scope="col" className="px-6 py-4 text-sm font-semibold text-slate-400">Step</th>
                <th role="columnheader" scope="col" className="px-6 py-4 text-sm font-semibold text-slate-400">{LANDING_COMPARE_MANUAL_LABEL}</th>
                <th role="columnheader" scope="col" className="px-6 py-4 text-sm font-semibold text-emerald-300">{LANDING_COMPARE_PRODUCT_LABEL}</th>
              </tr>
            </thead>
            <tbody role="rowgroup" className="block space-y-4 md:table-row-group md:space-y-0">
              {LANDING_COMPARE.map((row) => (
                <tr
                  key={row.id}
                  role="row"
                  className="block rounded-2xl border border-white/10 bg-card/70 p-5 md:table-row md:rounded-none md:border-0 md:border-b md:border-white/5 md:bg-transparent md:p-0 md:last:border-b-0"
                >
                  <th role="rowheader" scope="row" className="block pb-3 text-lg font-bold text-white md:table-cell md:w-1/4 md:px-6 md:py-5 md:align-top md:text-base">
                    {row.step}
                  </th>
                  <td role="cell" className="block pb-3 text-sm leading-relaxed text-slate-400 md:table-cell md:w-[37.5%] md:px-6 md:py-5 md:align-top">
                    <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-400 md:hidden" aria-hidden="true">
                      {LANDING_COMPARE_MANUAL_LABEL}
                    </span>
                    {row.manual}
                  </td>
                  <td role="cell" className="block text-sm leading-relaxed text-slate-100 md:table-cell md:px-6 md:py-5 md:align-top">
                    <span className="mb-1 block text-xs font-semibold uppercase tracking-wide text-emerald-300 md:hidden" aria-hidden="true">
                      {LANDING_COMPARE_PRODUCT_LABEL}
                    </span>
                    {row.guardentra}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section className="container mx-auto px-6 pb-28">
          <h2 className="text-3xl md:text-5xl font-bold mb-4 tracking-tight text-center">
            For teams whose customers and auditors <span className="text-emerald-300">ask about vendors</span>
          </h2>
          <p className="text-slate-400 max-w-2xl mx-auto text-center text-lg mb-16">
            Made for US companies of about 200 to 2,000 people.
          </p>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {AUDIENCES.map((item) => (
              <div key={item.title} className="rounded-2xl border border-white/10 bg-card/70 p-8">
                <span className={`mb-6 flex h-12 w-12 items-center justify-center rounded-xl border ${item.tone}`}>
                  <item.icon className="h-6 w-6" aria-hidden="true" />
                </span>
                <h3 className="text-2xl font-bold mb-3 tracking-tight">{item.title}</h3>
                <p className="text-slate-300 leading-relaxed text-sm">{item.desc}</p>
              </div>
            ))}
          </div>
          <div className="mt-10 rounded-2xl border border-blue-500/20 bg-card/70 p-8 text-center">
            <h3 className="text-2xl font-bold tracking-tight">Published prices</h3>
            <p className="mx-auto mt-3 max-w-2xl text-sm leading-relaxed text-slate-300">
              Free covers up to {FREE_PLAN.vendorCap} vendors.
              Starter is ${STARTER_PRICE} a month for up to {PLANS.starter.vendorCap} vendors and {PLANS.starter.seatCap} seats.
              Professional is ${PROFESSIONAL_PRICE} a month for up to {PLANS.professional.vendorCap} vendors and {PLANS.professional.seatCap} seats.
            </p>
            <Link
              to="/pricing"
              className="mt-6 inline-flex h-11 items-center gap-2 rounded-lg border border-white/20 px-5 text-sm font-semibold text-slate-100 hover:bg-white/5"
            >
              Compare plans
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Link>
          </div>
        </section>

        <section id="packs" className="border-y border-white/5 bg-white/[0.02] py-16">
          <div className="container mx-auto px-6 text-center">
            <h2 className="text-2xl font-bold tracking-tight mb-4">Assessment packs</h2>
            <p className="max-w-2xl mx-auto text-sm text-slate-400 mb-8">
              {SAFE_PACK_BASELINE} They collect your vendor’s answers. They do not certify compliance or
              reproduce the published standards.
            </p>
            <ul className="flex flex-wrap justify-center items-center gap-x-12 gap-y-4">
              {PUBLIC_PACK_DOMAIN_LABELS.map((label) => (
                <li key={label} className="font-display font-bold text-xl tracking-tight text-slate-300">
                  {label}
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section id="faq" className="container mx-auto max-w-3xl px-6 pt-28" aria-labelledby="faq-heading">
          <h2 id="faq-heading" className="text-3xl md:text-5xl font-bold mb-10 tracking-tight text-center">
            Questions and answers
          </h2>
          <div className="divide-y divide-white/10 rounded-2xl border border-white/10 bg-card/70">
            {LANDING_FAQ.map((item) => (
              <details key={item.id} className="group px-6">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-4 -mx-3 rounded-lg px-3 py-5 text-left text-base font-semibold text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [&::-webkit-details-marker]:hidden">
                  {item.question}
                  <ChevronDown
                    className="h-5 w-5 shrink-0 text-slate-400 transition-transform group-open:rotate-180"
                    aria-hidden="true"
                  />
                </summary>
                <p className="pb-5 text-sm leading-relaxed text-slate-300">{item.answer}</p>
              </details>
            ))}
          </div>
        </section>

        <section className="container mx-auto px-6 py-28 text-center">
          <div className="rounded-3xl border border-blue-400/30 bg-gradient-to-br from-blue-600/25 via-card/70 to-emerald-500/20 px-6 py-16">
            <h2 className="text-3xl md:text-5xl font-bold mb-6">
              Try it with your first vendor
            </h2>
            <p className="text-slate-300 mb-10 max-w-xl mx-auto">
              Create an account and send a questionnaire today, or ask us for a walkthrough first.
            </p>
            <div className="flex flex-col items-center justify-center gap-4 sm:flex-row">
              <Link
                to="/login?signup=1"
                className="inline-flex h-14 items-center gap-3 rounded-xl bg-primary px-8 text-lg font-semibold text-primary-foreground hover:bg-primary/90"
              >
                Start free
                <ArrowRight className="h-5 w-5" aria-hidden="true" />
              </Link>
              <a
                href={DEMO_MAILTO}
                className="inline-flex h-14 items-center rounded-xl border border-white/20 px-8 text-lg font-semibold text-slate-100 hover:bg-white/5"
              >
                Request a demo
              </a>
            </div>
          </div>
        </section>
      </main>

      <PublicFooter />
    </div>
  );
}
