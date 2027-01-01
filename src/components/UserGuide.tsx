import React, { useRef } from 'react';
import {
  Shield,
  Building2,
  ListChecks,
  ClipboardCheck,
  Send,
  Gavel,
  Scale,
  Settings as SettingsIcon,
  LifeBuoy,
  type LucideIcon,
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { Button } from './ui/button';
import { SUPPORT_EMAIL, SUPPORT_MAILTO } from '../lib/brand';
import { FEATURES } from '../lib/featureFlags';
import { authHeaders } from '../lib/authHeaders';
import { openSupportChat, setSupportHeaderProvider } from '../lib/support/supportChatClient';
import { useDialogFocus } from '../lib/useDialogFocus';

interface GuideStep {
  icon: LucideIcon;
  title: string;
  description: string;
  /** Where in the product this happens. */
  where: string;
}

// Only what a customer can use today. Hidden modules are not described here.
const steps: GuideStep[] = [
  {
    icon: Building2,
    title: '1. Add your vendors',
    description:
      'List the companies you work with, one at a time or with a bulk import. Record how critical each vendor is.',
    where: 'Vendors',
  },
  {
    icon: ListChecks,
    title: '2. Triage the risk',
    description:
      'Answer five questions about the relationship. Guardentra recommends how deep the assessment should be: Lite, Standard, or Enhanced.',
    where: 'Vendors',
  },
  {
    icon: ClipboardCheck,
    title: '3. Build the assessment',
    description:
      'Pick one or more assessment packs. Duplicate questions across packs are removed, and you preview the questionnaire before it goes out.',
    where: 'Assessments',
  },
  {
    icon: Send,
    title: '4. The vendor answers',
    description:
      'Your vendor gets a private link to a questionnaire page. They do not need a Guardentra account, and you can follow their progress.',
    where: 'Assessments',
  },
  {
    icon: Gavel,
    title: '5. Review and decide',
    description:
      'Read the answers, note exceptions, and record your decision: approve, approve with conditions, ask for remediation, or reject.',
    where: 'Assessments',
  },
  {
    icon: Scale,
    title: 'Check audit readiness',
    description:
      'Audit Lab summarizes how ready you are for an audit, based on your vendor assessments, and lists what to fix first.',
    where: 'Audit Lab',
  },
  {
    icon: SettingsIcon,
    title: 'Team and settings',
    description:
      'Invite teammates and set the company name and logo that vendors see on their questionnaires.',
    where: 'Settings',
  },
];

export function UserGuide({ isOpen, onClose }: { isOpen: boolean, onClose: () => void }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  // Focus moves into the guide, Tab stays inside it, Escape closes it.
  useDialogFocus(dialogRef, onClose, isOpen);
  return (
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="absolute inset-0 bg-slate-950/80 backdrop-blur-md"
          />
          <motion.div 
            initial={{ scale: 0.9, opacity: 0, y: 20 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={{ scale: 0.9, opacity: 0, y: 20 }}
            ref={dialogRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label="Quick guide"
            className="relative flex max-h-[85vh] w-full max-w-4xl flex-col overflow-hidden rounded-3xl border border-white/10 bg-slate-900 shadow-2xl md:flex-row"
          >
            <div className="w-full shrink-0 space-y-6 border-b border-white/5 bg-black/20 p-6 md:w-72 md:border-b-0 md:border-r md:p-8">
              <div className="flex items-center gap-3">
                <div className="rounded-xl border border-primary/30 bg-primary/20 p-2.5">
                  <Shield className="h-6 w-6 text-primary-text" />
                </div>
                <h2 className="font-display text-xl font-bold text-white">Quick guide</h2>
              </div>
              <p className="text-sm leading-relaxed text-slate-400">
                Guardentra takes each vendor from being added to a recorded decision. The step bar at the top of
                Vendors and Assessments shows where you are.
              </p>
              <Button data-autofocus onClick={onClose} className="w-full border border-white/10 bg-white/5 text-white hover:bg-white/10">
                Close guide
              </Button>
            </div>

            <div className="custom-scrollbar flex-1 space-y-8 overflow-y-auto bg-black/40 p-6 md:p-10">
              <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
                {steps.map((step) => (
                  <div key={step.title} className="space-y-2">
                    <div className="flex items-center gap-3">
                      <div className="rounded-xl border border-primary/20 bg-primary/10 p-2.5 text-primary-text">
                        <step.icon className="h-5 w-5" aria-hidden="true" />
                      </div>
                      <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">{step.where}</span>
                    </div>
                    <h3 className="text-base font-bold text-white">{step.title}</h3>
                    <p className="text-sm leading-relaxed text-slate-400">{step.description}</p>
                  </div>
                ))}
              </div>

              <div className="flex items-center gap-4 rounded-2xl border border-primary/20 bg-primary/10 p-5">
                <LifeBuoy className="h-6 w-6 shrink-0 text-primary-text" aria-hidden="true" />
                <p className="text-sm text-slate-300">
                  Need help? Email{' '}
                  <a href={SUPPORT_MAILTO} className="text-primary-text underline-offset-2 hover:underline">
                    {SUPPORT_EMAIL}
                  </a>
                  .
                  {FEATURES.supportChat && (
                    <>
                      {' '}
                      <button
                        type="button"
                        onClick={() => {
                          // Signed in: the team sees which customer wrote. No workspace data is sent.
                          setSupportHeaderProvider(() => authHeaders());
                          onClose();
                          openSupportChat();
                        }}
                        className="text-primary-text underline-offset-2 hover:underline"
                      >
                        Or chat with our AI assistant
                      </button>
                      .
                    </>
                  )}
                </p>
              </div>
              {/* A soft fade at the lower edge shows there is more to scroll to. */}
              <div
                aria-hidden="true"
                className="pointer-events-none sticky bottom-0 -mb-6 h-10 bg-gradient-to-t from-slate-950 to-transparent md:-mb-10"
              />
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
