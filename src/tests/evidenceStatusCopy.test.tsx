import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import {
  AI_NEEDS_CHECKED_FILE,
  evidenceStatusCopy,
  uploadErrorForPeople,
} from '../lib/vendor/evidenceStatusCopy';
import { EVIDENCE_STATES, type EvidenceState } from '../lib/vendor/evidenceTrust';
import { validateEvidenceFile } from '../lib/vendor/validators';
import { EVIDENCE_MAX_BYTES } from '../lib/vendor/constants';
import { PortalEvidenceFiles } from '../components/portal/PortalEvidenceFiles';

const NOT_YET_CHECKED: EvidenceState[] = ['uploaded', 'validation_pending', 'validated', 'scan_pending'];
const ENGINEER_WORDS = /authoritative|metadata|quarantin|malformed|validated|scan_|trust map/i;

describe('file status wording', () => {
  it('covers every backend state for both audiences without engineer words', () => {
    for (const state of [...EVIDENCE_STATES, 'missing', 'unknown', 'malformed'] as const) {
      for (const audience of ['vendor', 'reviewer'] as const) {
        const copy = evidenceStatusCopy(state, audience);
        expect(copy.label.length).toBeGreaterThan(3);
        expect(`${copy.label} ${copy.help ?? ''}`).not.toMatch(ENGINEER_WORDS);
      }
    }
  });

  it('never calls a file safe, clean or passed before the scanner has said so', () => {
    for (const state of NOT_YET_CHECKED) {
      for (const audience of ['vendor', 'reviewer'] as const) {
        const copy = evidenceStatusCopy(state, audience);
        expect(copy.tone).toBe('wait');
        expect(`${copy.label} ${copy.help ?? ''}`).not.toMatch(/\bsafe\b|\bclean\b|check passed|protected|malware-free/i);
      }
    }
    expect(evidenceStatusCopy('clean', 'vendor')).toEqual({ label: 'Virus check passed', tone: 'ok' });
  });

  it('gives a next step for every file that is not usable', () => {
    for (const state of ['quarantined', 'scan_failed', 'unknown', 'missing', 'malformed'] as const) {
      expect(evidenceStatusCopy(state, 'vendor').help).toMatch(/upload/i);
      expect(evidenceStatusCopy(state, 'reviewer').help).toBeTruthy();
    }
    expect(evidenceStatusCopy('quarantined', 'vendor').tone).toBe('blocked');
    expect(evidenceStatusCopy('scan_failed', 'reviewer').tone).toBe('blocked');
  });
});

describe('upload errors shown to vendors', () => {
  it('passes through messages written for people', () => {
    expect(uploadErrorForPeople(new Error('File must be 25MB or smaller.'))).toBe('File must be 25MB or smaller.');
    expect(uploadErrorForPeople(new Error('Allowed types: PDF, DOCX, XLSX, PNG, JPG.'))).toMatch(/^Allowed types/);
    expect(uploadErrorForPeople(new Error('This file is empty. Choose a file with content.'))).toMatch(/empty/);
  });

  it('never shows a storage or developer message', () => {
    const raw = Object.assign(new Error("Firebase Storage: User does not have permission to access 'portal/a/b'. (storage/unauthorized)"), {
      code: 'storage/unauthorized',
    });
    expect(uploadErrorForPeople(raw)).toMatch(/not allowed to upload/);
    expect(uploadErrorForPeople(raw)).not.toMatch(/Firebase|storage\/|portal\/a/);
    expect(uploadErrorForPeople(new Error('Failed to fetch'))).toBe(
      'The upload did not go through. Check your connection and try again.',
    );
    expect(uploadErrorForPeople(undefined)).toMatch(/did not go through/);
  });

  it('the portal source carries no developer text', () => {
    const source = fs.readFileSync(path.resolve(__dirname, '../pages/VendorPortal.tsx'), 'utf8');
    expect(source).not.toMatch(/Check Storage rules|anonymous auth|No malware scanner is configured|authoritative trusted/);
    expect(AI_NEEDS_CHECKED_FILE).toMatch(/passed the virus check/);
  });
});

describe('file checks before upload', () => {
  const file = (size: number, name = 'report.pdf', type = 'application/pdf') => {
    const f = new File(['x'], name, { type });
    Object.defineProperty(f, 'size', { value: size });
    return f;
  };
  it('refuses an empty file and a file at or over the limit, as the server does', () => {
    expect(validateEvidenceFile(file(0))).toMatch(/empty/);
    expect(validateEvidenceFile(file(EVIDENCE_MAX_BYTES))).toMatch(/25MB/);
    expect(validateEvidenceFile(file(EVIDENCE_MAX_BYTES - 1))).toBeNull();
  });
  it('refuses a type that is not on the list', () => {
    expect(validateEvidenceFile(file(10, 'run.exe', 'application/x-msdownload'))).toMatch(/Allowed types/);
  });
});

describe('PortalEvidenceFiles', () => {
  const files = [
    { fileName: 'soc2.pdf', storagePath: 'p/soc2.pdf' },
    { fileName: 'bad.pdf', storagePath: 'p/bad.pdf' },
    { fileName: 'new.pdf', storagePath: 'p/new.pdf' },
  ];
  const states: Record<string, EvidenceState> = {
    'p/soc2.pdf': 'clean',
    'p/bad.pdf': 'quarantined',
    'p/new.pdf': 'scan_pending',
  };

  it('shows each file with a plain status and the next step for a blocked one', () => {
    render(
      <PortalEvidenceFiles files={files} stateOf={(f) => states[f.storagePath]} canRemove onOpen={() => {}} onRemove={() => {}} />,
    );
    expect(screen.getByText('Virus check passed')).toBeInTheDocument();
    expect(screen.getByText('Being checked for viruses')).toBeInTheDocument();
    expect(screen.getByText('Blocked by the security check')).toBeInTheDocument();
    expect(screen.getByText(/Remove it and upload a different copy/)).toBeInTheDocument();
    expect(screen.getByTestId('portal-evidence-files')).toHaveAttribute('aria-live', 'polite');
  });

  it('removes and opens the file the vendor picked', () => {
    const onRemove = vi.fn();
    const onOpen = vi.fn();
    render(
      <PortalEvidenceFiles files={files} stateOf={(f) => states[f.storagePath]} canRemove onOpen={onOpen} onRemove={onRemove} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Remove bad.pdf' }));
    expect(onRemove).toHaveBeenCalledWith(files[1]);
    fireEvent.click(screen.getByRole('button', { name: 'soc2.pdf' }));
    expect(onOpen).toHaveBeenCalledWith(files[0]);
  });

  it('offers no remove button while uploads are off', () => {
    render(
      <PortalEvidenceFiles files={files} stateOf={(f) => states[f.storagePath]} canRemove={false} onOpen={() => {}} onRemove={() => {}} />,
    );
    expect(screen.queryByRole('button', { name: /Remove/ })).toBeNull();
  });
});
