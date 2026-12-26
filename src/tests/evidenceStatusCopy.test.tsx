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
import { uploadEvidenceBatch } from '../lib/vendor/evidenceBatch';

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

  it('says a check is running only when the file is with the scanner', () => {
    expect(evidenceStatusCopy('scan_pending', 'vendor')).toMatchObject({ label: 'Being checked for viruses', busy: true });
    for (const state of ['uploaded', 'validation_pending', 'validated'] as const) {
      const copy = evidenceStatusCopy(state, 'reviewer');
      expect(copy.label).toBe('Waiting for the virus check');
      expect(copy.busy).toBeUndefined();
      expect(copy.help).toMatch(/no check result/);
    }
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
    expect(uploadErrorForPeople(new Error('File must be smaller than 25MB.'))).toBe('File must be smaller than 25MB.');
    expect(uploadErrorForPeople(new Error('Vendor attachments must be 20MB or smaller.'))).toMatch(/20MB/);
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
    expect(screen.getByTestId('portal-evidence-status')).toHaveTextContent(
      'soc2.pdf: Virus check passed. bad.pdf: Blocked by the security check. new.pdf: Being checked for viruses',
    );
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

  it('while uploads are off: no remove button and no advice the vendor cannot follow', () => {
    render(
      <PortalEvidenceFiles files={files} stateOf={(f) => states[f.storagePath]} canRemove={false} onOpen={() => {}} onRemove={() => {}} />,
    );
    expect(screen.queryByRole('button', { name: /Remove/ })).toBeNull();
    expect(screen.getByText('Blocked by the security check')).toBeInTheDocument();
    expect(screen.queryByText(/Remove it|upload/i)).toBeNull();
  });

  it('renders nothing without files', () => {
    const { container } = render(
      <PortalEvidenceFiles files={[]} stateOf={() => 'clean'} canRemove onOpen={() => {}} onRemove={() => {}} />,
    );
    expect(container.innerHTML).toBe('');
  });
});

describe('uploadEvidenceBatch (several files at once)', () => {
  const mk = (name: string) => new File(['x'], name, { type: 'application/pdf' });

  it('keeps every file: each add reads the list as it is then, not as it was at the start', async () => {
    let list: string[] = ['existing.pdf'];
    const commits: string[][] = [];
    const result = await uploadEvidenceBatch<string>({
      files: [mk('a.pdf'), mk('b.pdf'), mk('c.pdf')],
      uploadOne: async (file) => file.name,
      getList: () => list,
      commitList: (next) => {
        list = next;
        commits.push(next);
      },
      describeError: () => 'failed',
    });
    expect(list).toEqual(['existing.pdf', 'a.pdf', 'b.pdf', 'c.pdf']);
    expect(commits[commits.length - 1]).toEqual(['existing.pdf', 'a.pdf', 'b.pdf', 'c.pdf']);
    expect(result).toEqual({ added: ['a.pdf', 'b.pdf', 'c.pdf'], failures: [] });
  });

  it('picks up a change made to the list while a file was uploading', async () => {
    let list: string[] = [];
    await uploadEvidenceBatch<string>({
      files: [mk('a.pdf'), mk('b.pdf')],
      uploadOne: async (file) => {
        if (file.name === 'b.pdf') list = list.filter((x) => x !== 'a.pdf'); // vendor removed a.pdf meanwhile
        return file.name;
      },
      getList: () => list,
      commitList: (next) => {
        list = next;
      },
      describeError: () => 'failed',
    });
    expect(list).toEqual(['b.pdf']);
  });

  it('one refused file does not stop the others, and is reported by name', async () => {
    let list: string[] = [];
    const result = await uploadEvidenceBatch<string>({
      files: [mk('a.pdf'), mk('bad.exe'), mk('c.pdf')],
      uploadOne: async (file) => {
        if (file.name === 'bad.exe') throw new Error('Allowed types: PDF, DOCX, XLSX, PNG, JPG.');
        return file.name;
      },
      getList: () => list,
      commitList: (next) => {
        list = next;
      },
      describeError: uploadErrorForPeople,
    });
    expect(list).toEqual(['a.pdf', 'c.pdf']);
    expect(result.failures).toEqual(['bad.exe: Allowed types: PDF, DOCX, XLSX, PNG, JPG.']);
  });
});

describe('portal wiring for a batch', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../pages/VendorPortal.tsx'), 'utf8');
  it('reads the file list, answers and comments from refs when a file finishes', () => {
    expect(source).toContain('getList: () => evidenceRef.current[question.id] || []');
    // The save reads all four refs at the moment it runs (#436 B8), so no caller hands it a copy.
    expect(source).toContain('const nextAnswers = answersRef.current;');
    expect(source).toContain('const nextComments = commentsRef.current;');
    expect(source).toContain('const nextEvidence = evidenceRef.current;');
    expect(source).toContain('const props = proposalsRef.current;');
    expect(source).not.toMatch(/scheduleSave\([^)]/);
    expect(source).not.toMatch(/persistDraft\([^)]/);
    expect(source).toContain('if (assessmentIdRef.current !== batchAssessmentId) return;');
    expect(source).toContain('trustedEvidenceFileNames(evidence[currentQuestion.id] || [], trustMap)');
    expect(source).toContain('evidenceRef.current = next;');
  });
});
