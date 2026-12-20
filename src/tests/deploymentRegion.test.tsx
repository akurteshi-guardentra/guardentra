import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import * as firestore from 'firebase/firestore';
import { DataRegionCard } from '../components/DataRegionCard';
import { dataRegionNotice } from '../lib/dataRegionNotice';
import {
  assertDeploymentRegionConfig,
  deploymentDataRegion,
} from '../../server/lib/deploymentRegion';

vi.mock('../lib/AuthContext', () => ({
  useAuth: () => ({ user: null, profile: { organizationId: 'org-1', role: 'admin' }, loading: false }),
}));

function orgSnap(data: Record<string, unknown>) {
  return { exists: () => true, data: () => data };
}

/** Residency wording the product may not use without verified facts and approval. */
const RESIDENCY_CLAIM = /stored in|hosted in|resides|United States|European Union|will (not )?be moved|agreement/i;

describe('server deployment region', () => {
  it('is us when unset and accepts only us or eu', () => {
    expect(deploymentDataRegion({})).toBe('us');
    expect(deploymentDataRegion({ DEPLOYMENT_DATA_REGION: '  ' })).toBe('us');
    expect(deploymentDataRegion({ DEPLOYMENT_DATA_REGION: 'EU' })).toBe('eu');
    expect(deploymentDataRegion({ DEPLOYMENT_DATA_REGION: ' us ' })).toBe('us');
  });

  it('stops start-up on a value it does not know instead of answering us', () => {
    for (const bad of ['europe', 'eu-west', 'ap', 'u s']) {
      expect(() => assertDeploymentRegionConfig({ DEPLOYMENT_DATA_REGION: bad })).toThrow(/must be "us" or "eu"/);
    }
    expect(() => assertDeploymentRegionConfig({})).not.toThrow();
  });

  it('is checked at start-up, reported in health, and never read from a request', () => {
    const server = readFileSync('server.ts', 'utf8');
    expect(server).toMatch(/assertDeploymentRegionConfig\(process\.env\)/);
    expect(server).toMatch(/dataRegion: deploymentDataRegion\(process\.env\)/);
    const lib = readFileSync('server/lib/deploymentRegion.ts', 'utf8');
    expect(lib).not.toMatch(/req\.|headers|query|body/);
  });

  it('no deployment config sets the variable yet, so every deployment reports us', () => {
    for (const file of ['apphosting.yaml', 'apphosting.staging.yaml']) {
      let text = '';
      try {
        text = readFileSync(file, 'utf8');
      } catch {
        continue;
      }
      expect(text).not.toMatch(/DEPLOYMENT_DATA_REGION/);
    }
  });
});

describe('data region wording', () => {
  it('says no choice is offered and makes no residency claim', () => {
    const none = dataRegionNotice(null);
    expect(none.statement).toMatch(/does not offer a choice of data region yet/);
    expect(none.preference).toBeNull();
    expect(dataRegionNotice('ap').preference).toBeNull();
    expect(dataRegionNotice({}).preference).toBeNull();
    for (const pinned of ['eu', 'us']) {
      const notice = dataRegionNotice(pinned);
      expect(notice.preference).toMatch(new RegExp(`preference for ${pinned.toUpperCase()} hosting`));
      expect(notice.preference).toMatch(/did not move or relocate any data/);
      expect(`${notice.statement} ${notice.preference}`).not.toMatch(RESIDENCY_CLAIM);
    }
    expect(none.statement).not.toMatch(RESIDENCY_CLAIM);
  });
});

describe('DataRegionCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('is read-only: no selector, no button, no write', async () => {
    vi.mocked(firestore.getDoc).mockResolvedValue(orgSnap({}) as never);
    render(<DataRegionCard />);
    expect(screen.getByTestId('data-region-statement')).toHaveTextContent('does not offer a choice of data region yet');
    await waitFor(() => expect(firestore.getDoc).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('data-region-preference')).not.toBeInTheDocument();
    expect(firestore.updateDoc).not.toHaveBeenCalled();
    expect(readFileSync('src/components/DataRegionCard.tsx', 'utf8')).not.toMatch(/updateDoc|setDoc/);
  });

  it('shows a pinned EU value as a recorded preference, not as the current region', async () => {
    vi.mocked(firestore.getDoc).mockResolvedValue(orgSnap({ dataRegion: 'eu' }) as never);
    const { container } = render(<DataRegionCard />);
    expect(await screen.findByTestId('data-region-preference')).toHaveTextContent(
      'recorded a preference for EU hosting',
    );
    expect(container.textContent).not.toMatch(/locked|Current region/i);
    expect(container.textContent).not.toMatch(RESIDENCY_CLAIM);
  });

  it('still shows the statement when the organization record cannot be read', async () => {
    vi.mocked(firestore.getDoc).mockRejectedValue(new Error('permission-denied'));
    const { container } = render(<DataRegionCard />);
    await waitFor(() => expect(firestore.getDoc).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('data-region-statement')).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/permission-denied/);
  });
});
