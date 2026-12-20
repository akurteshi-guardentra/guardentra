import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import * as firestore from 'firebase/firestore';
import { DataRegionCard } from '../components/DataRegionCard';
import { deploymentRegion, parseDeploymentRegion, regionStatement } from '../lib/deploymentRegion';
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
});

describe('web app deployment region', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('defaults to us and reads the build-time value', () => {
    expect(parseDeploymentRegion(undefined)).toBe('us');
    expect(parseDeploymentRegion('nonsense')).toBe('us');
    expect(parseDeploymentRegion(' EU ')).toBe('eu');
    expect(deploymentRegion()).toBe('us');
    vi.stubEnv('VITE_DATA_REGION', 'eu');
    expect(deploymentRegion()).toBe('eu');
  });

  it('new organizations take the region of the deployment', () => {
    const bootstrap = readFileSync('src/lib/orgBootstrap.ts', 'utf8');
    expect(bootstrap).toMatch(/dataRegion: deploymentRegion\(\)/);
    expect(bootstrap).not.toMatch(/dataRegion: 'us'/);
  });

  it('states the location, an older differing preference, and the sign-in exception', () => {
    expect(regionStatement('us', null)).toEqual({
      stored: "This workspace's data is stored in the United States.",
      preference: null,
      exception: null,
    });
    expect(regionStatement('us', 'us').preference).toBeNull();
    expect(regionStatement('us', 'ap').preference).toBeNull();
    const pinnedEu = regionStatement('us', 'eu');
    expect(pinnedEu.stored).toBe("This workspace's data is stored in the United States.");
    expect(pinnedEu.preference).toMatch(/recorded a preference for hosting in the European Union/);
    expect(pinnedEu.preference).toMatch(/did not move any data/);
    const eu = regionStatement('eu', 'eu');
    expect(eu.stored).toBe("This workspace's data is stored in the European Union.");
    expect(eu.exception).toMatch(/sign-in account details .* in the United States/);
  });
});

describe('DataRegionCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('is read-only: no selector, no button, no write', async () => {
    vi.mocked(firestore.getDoc).mockResolvedValue(orgSnap({ dataRegion: 'us' }) as never);
    render(<DataRegionCard />);
    expect(screen.getByTestId('data-region-stored')).toHaveTextContent('stored in the United States');
    await Promise.resolve();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('data-region-preference')).not.toBeInTheDocument();
    expect(firestore.updateDoc).not.toHaveBeenCalled();
    expect(readFileSync('src/components/DataRegionCard.tsx', 'utf8')).not.toMatch(/updateDoc|setDoc/);
  });

  it('tells an organization that pinned EU that its data is in the United States', async () => {
    vi.mocked(firestore.getDoc).mockResolvedValue(orgSnap({ dataRegion: 'eu' }) as never);
    render(<DataRegionCard />);
    expect(await screen.findByTestId('data-region-preference')).toHaveTextContent(/did not move any data/);
    expect(screen.getByTestId('data-region-stored')).toHaveTextContent('stored in the United States');
    expect(screen.queryByText(/locked/i)).not.toBeInTheDocument();
  });

  it('still states the location when the organization record cannot be read', async () => {
    vi.mocked(firestore.getDoc).mockRejectedValue(new Error('permission-denied'));
    render(<DataRegionCard />);
    expect(screen.getByTestId('data-region-stored')).toHaveTextContent('stored in the United States');
    await Promise.resolve();
    expect(screen.queryByText(/permission-denied/)).not.toBeInTheDocument();
  });
});
