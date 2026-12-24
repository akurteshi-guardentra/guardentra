import React, { useEffect, useState } from 'react';
import { PublicFooter, PublicHeader } from '../components/public/PublicChrome';
import { usePageTitle } from '../lib/pageTitle';
import type { LegalPageMeta, LegalPageView } from '../lib/legal/legalIndex';
import {
  findBlanks,
  isCompleteDocument,
  loadLegalDocument,
  type LegalBlock,
  type LegalDocument,
} from '../lib/legal/legalContent';
import { PublicNotFound } from './PublicNotFound';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "2027-01-05" -> "5 January 2027", without a time zone shifting the day. */
export function formatEffectiveDate(day: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return day;
  const month = MONTHS[Number(match[2]) - 1];
  return month ? `${Number(match[3])} ${month} ${match[1]}` : day;
}

function Block({ block }: { block: LegalBlock }) {
  if (block.kind === 'p') return <p>{block.text}</p>;
  if (block.kind === 'list') {
    return (
      <ul className="list-disc space-y-2 pl-6">
        {block.items.map((item, index) => (
          <li key={index}>{item}</li>
        ))}
      </ul>
    );
  }
  return (
    <div className="overflow-x-auto rounded-lg border border-white/10">
      <table className="w-full min-w-[32rem] text-left text-sm">
        <thead className="bg-white/5 text-slate-200">
          <tr>
            {block.head.map((cell, index) => (
              <th key={index} scope="col" className="px-4 py-3 font-semibold">
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {block.rows.map((row, rowIndex) => (
            <tr key={rowIndex} className="border-t border-white/10 align-top">
              {row.map((cell, index) =>
                index === 0 ? (
                  <th key={index} scope="row" className="px-4 py-3 font-medium text-slate-200">
                    {cell}
                  </th>
                ) : (
                  <td key={index} className="px-4 py-3">
                    {cell}
                  </td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function DraftBanner({ doc }: { doc: LegalDocument }) {
  const blanks = findBlanks(doc).length;
  return (
    <aside
      data-testid="legal-draft-banner"
      aria-label="Draft notice"
      className="mb-8 rounded-lg border border-amber-500/40 bg-amber-500/10 p-4 text-sm text-amber-100"
    >
      <p className="font-semibold">Draft for legal review. Not published and not in effect.</p>
      <p className="mt-1">
        This preview works on a local address only. {blanks} blank{blanks === 1 ? '' : 's'} in [square brackets] and{' '}
        {doc.openItems.length} open question{doc.openItems.length === 1 ? '' : 's'} remain before it can be approved.
      </p>
      {doc.openItems.length > 0 && (
        <ul className="mt-3 list-disc space-y-1 pl-5">
          {doc.openItems.map((item, index) => (
            <li key={index}>{item}</li>
          ))}
        </ul>
      )}
    </aside>
  );
}

/** The page itself, for a document that is already loaded. */
export function LegalDocumentView({ meta, view, doc }: { meta: LegalPageMeta; view: LegalPageView; doc: LegalDocument }) {
  const draft = view === 'draft-preview';
  return (
    <div className="flex min-h-screen flex-col bg-background text-white selection:bg-blue-500/30">
      <PublicHeader />
      <main className="container mx-auto w-full max-w-3xl flex-1 px-6 pb-24 pt-10 md:pt-16">
        {draft && <DraftBanner doc={doc} />}
        <h1 className="font-display text-4xl font-bold tracking-tight">{meta.title}</h1>
        {!draft && (
          <p className="mt-3 text-sm text-slate-400" data-testid="legal-version">
            Effective {formatEffectiveDate(meta.effectiveDate)} · Version {meta.version}
          </p>
        )}
        <div className="mt-8 space-y-4 leading-relaxed text-slate-300">
          {doc.intro.map((text, index) => (
            <p key={index}>{text}</p>
          ))}
          {doc.sections.map((section, sectionIndex) => (
            <section key={sectionIndex} className="space-y-4 pt-6">
              <h2 className="font-display text-xl font-semibold text-white">{section.heading}</h2>
              {section.blocks.map((block, index) => (
                <Block key={index} block={block} />
              ))}
            </section>
          ))}
        </div>
      </main>
      <PublicFooter />
    </div>
  );
}

/**
 * A Privacy, Terms or Security page. Static: no sign-in state. App.tsx only
 * renders it when the page may be shown (see legalIndex.ts); this component
 * checks the text once more and falls back to "Page not found" when an
 * approved page still has a blank or an open question.
 */
export function LegalPage({ meta, view }: { meta: LegalPageMeta; view: LegalPageView }) {
  usePageTitle(meta.title);
  const [doc, setDoc] = useState<LegalDocument | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    setDoc(null);
    setFailed(false);
    loadLegalDocument(meta.slug).then(
      (loaded) => {
        if (live) setDoc(loaded);
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [meta.slug]);

  // A draft is never for search engines.
  useEffect(() => {
    if (view !== 'draft-preview') return undefined;
    const tag = document.createElement('meta');
    tag.name = 'robots';
    tag.content = 'noindex';
    document.head.appendChild(tag);
    return () => {
      tag.remove();
    };
  }, [view]);

  if (failed) return <PublicNotFound />;
  if (!doc) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-blue-500 border-t-transparent" aria-label="Loading" />
      </div>
    );
  }
  if (view === 'published' && !isCompleteDocument(doc)) return <PublicNotFound />;
  return <LegalDocumentView meta={meta} view={view} doc={doc} />;
}
