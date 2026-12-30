/**
 * Homepage questions and answers. Every answer states only what the product
 * does today, and every number comes from the plan constants so it cannot
 * drift from the pricing page.
 */
import { FREE_PLAN, PLANS } from './plans';
import { PRICING_PLANS } from './pricingPlans';
import { SUPPORT_EMAIL } from './brand';
import { SAFE_PACK_BASELINE } from './vendor/safePackWording';

export type LandingFaqItem = { id: string; question: string; answer: string };

const priceOf = (id: 'starter' | 'professional') => PRICING_PLANS.find((p) => p.id === id)!.price.monthly;

export const LANDING_FAQ: LandingFaqItem[] = [
  {
    id: 'card',
    question: 'Do I need a credit card to start?',
    answer: `No. The Free plan covers up to ${FREE_PLAN.vendorCap} vendors and starts when you create an account. No card is asked for.`,
  },
  {
    id: 'vendor-account',
    question: 'Do my vendors need an account?',
    answer:
      'No. Each vendor answers through a private link. Answers are saved as the vendor goes, and the vendor confirms and submits at the end.',
  },
  {
    id: 'packs',
    question: 'What does a questionnaire cover?',
    answer: `${SAFE_PACK_BASELINE} Questionnaires collect vendor answers; they do not certify compliance.`,
  },
  {
    id: 'decision',
    question: 'Who makes the decision on a vendor?',
    answer:
      'A person on your team. A reviewer records the outcome (approved, approved with conditions, sent back for remediation, or rejected), the residual risk and any conditions. Nothing is approved automatically.',
  },
  {
    id: 'record',
    question: 'What do I keep on record?',
    answer:
      'Each decision stays with the vendor, with who decided and when. You can download a PDF report for each vendor review.',
  },
  {
    id: 'team',
    question: 'Can my team work in the same workspace?',
    answer: `Yes. An administrator invites teammates by email from Settings; they join the workspace when they sign up with that address. Free and Starter include ${PLANS.starter.seatCap} seats each and Professional ${PLANS.professional.seatCap}.`,
  },
  {
    id: 'paid',
    question: 'How do I start a paid plan?',
    answer: `Starter is $${priceOf('starter')} a month and Professional is $${priceOf('professional')} a month. Online checkout is not available yet. To start a paid plan today, email ${SUPPORT_EMAIL}.`,
  },
];
