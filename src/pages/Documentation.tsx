import { PAGE_INTRO_CLASS, PAGE_TITLE_CLASS } from '../components/ui/typography';
import React from 'react';
import { Link } from 'react-router-dom';
import {
  Building2,
  ClipboardList,
  FileCheck,
  CreditCard,
  Settings,
} from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card';

const LIVE = [
  {
    name: 'Vendors',
    path: '/vendors',
    icon: Building2,
    desc: 'Add vendors, set business impact, and track assessment status.',
  },
  {
    name: 'Assessments',
    path: '/assessments',
    icon: ClipboardList,
    desc: 'Pick assessment packs, send the vendor a private link, and review the answers.',
  },
  {
    name: 'Audit Lab',
    path: '/audit-readiness',
    icon: FileCheck,
    desc: 'See an estimate of how ready you are for an audit, and the gaps. It is not a certification.',
  },
  {
    name: 'Settings',
    path: '/settings',
    icon: Settings,
    desc: 'Your company name and logo, teammates, and assessment pack versions.',
  },
  {
    name: 'Pricing',
    path: '/pricing',
    icon: CreditCard,
    desc: 'Free, Starter, Professional, Business and Enterprise plans, and the partner program.',
  },
];

export function Documentation() {
  return (
    <div className="mx-auto max-w-5xl space-y-8 animate-in fade-in duration-700 pb-20">
      <div className="space-y-4">
        <h1 className={PAGE_TITLE_CLASS}>
          Product guide
        </h1>
        <p className={`${PAGE_INTRO_CLASS} max-w-2xl`}>
          How to add vendors, send security assessments, review the answers, and check your audit
          readiness.
        </p>
        <Link
          to="/vendors"
          className="inline-flex h-10 items-center rounded-md bg-primary px-4 text-sm font-medium text-white hover:bg-primary/90"
        >
          Open vendors
        </Link>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {LIVE.map((item) => (
          <Card key={item.path} className="border-white/10 bg-slate-900/50">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base text-white">
                <item.icon className="h-5 w-5 text-primary-text" />
                {item.name}
              </CardTitle>
              <CardDescription>{item.desc}</CardDescription>
            </CardHeader>
            <CardContent>
              <Link
                to={item.path}
                className="text-sm font-medium text-primary-text underline-offset-2 hover:underline"
              >
                Go to {item.name} →
              </Link>
            </CardContent>
          </Card>
        ))}
      </div>

      <Card className="border-white/10 bg-slate-900/40">
        <CardHeader>
          <CardTitle className="text-white">How a vendor answers</CardTitle>
          <CardDescription>
            Add a vendor with a contact email, then start a new assessment. The vendor answers through a
            private link and needs no account. When the answers are in, review them on Assessments. An
            administrator can open the vendor's link from the Assessments list to see what the vendor sees. That
            link is the vendor's live questionnaire, so do not change answers there.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          <Link to="/assessments/new" className="text-sm text-primary-text hover:underline">
            New assessment →
          </Link>
          <span className="text-slate-600">·</span>
          <Link to="/pricing" className="text-sm text-primary-text hover:underline">
            View pricing →
          </Link>
        </CardContent>
      </Card>
    </div>
  );
}
