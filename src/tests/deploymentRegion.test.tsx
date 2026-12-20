import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import * as firestore from 'firebase/firestore';
import { DataRegionCard } from '../components/DataRegionCard';
import { dataRegionNotice } from '../lib/dataRegionNotice';
import {
  assertDeploymentRegionConfig,
  deploymentRegionHealth,
  deploymentRegionLabel,
} from '../../server/lib/deploymentRegion';

vi.mock('../lib/AuthContext', () => ({
  useAuth: () => ({ user: null, profile: { organizationId: 'org-1', role: 'admin' }, loading: false }),
}));

function orgSnap(data: Record<string, unknown>) {
  return { exists: () => true, data: () => data };
}

/** Residency wording the product may not use without verified facts and approval. */
const RESIDENCY_CLAIM = /stored in|hosted in|same hosting|resides|United States|European Union|will (not )?be moved|agreement|\byet\b|kept on record/i;

describe('server deployment region', () => {
  it('has no default: unset is null, and only us or eu are accepted', () => {
    expect(deploymentRegionLabel({})).toBeNull();
    expect(deploymentRegionLabel({ DEPLOYMENT_DATA_REGION: '  ' })).toBeNull();
    expect(deploymentRegionLabel({ DEPLOYMENT_DATA_REGION: 'EU' })).toBe('eu');
    expect(deploymentRegionLabel({ DEPLOYMENT_DATA_REGION: ' us ' })).toBe('us');
  });

  it('stops start-up on a value it does not know instead of answering us', () => {
    for (const bad of ['europe', 'eu-west', 'ap', 'u s']) {
      expect(() => assertDeploymentRegionConfig({ DEPLOYMENT_DATA_REGION: bad })).toThrow(/must be "us" or "eu"/);
    }
    expect(() => assertDeploymentRegionConfig({})).not.toThrow();
  });

  it('publishes nothing in health until an operator sets the label', () => {
    expect(deploymentRegionLabel({})).toBeNull();
    expect(deploymentRegionHealth({})).toEqual({});
    expect(deploymentRegionHealth({ DEPLOYMENT_DATA_REGION: 'eu' })).toEqual({ deploymentRegionLabel: 'eu' });
    expect(deploymentRegionHealth({ DEPLOYMENT_DATA_REGION: 'US' })).toEqual({ deploymentRegionLabel: 'us' });
    expect(() => deploymentRegionHealth({ DEPLOYMENT_DATA_REGION: 'ap' })).toThrow();
  });

  it('is checked at start-up, wired into health, and takes only the environment', () => {
    const server = readFileSync('server.ts', 'utf8');
    expect(server).toMatch(/assertDeploymentRegionConfig\(process\.env\)/);
    expect(server).toMatch(/\.\.\.deploymentRegionHealth\(process\.env\)/);
    expect(server).not.toMatch(/dataRegion:/);
    const lib = readFileSync('server/lib/deploymentRegion.ts', 'utf8');
    expect(lib).not.toMatch(/\breq\b|express/);
  });

  it('no deployment configuration sets the label', () => {
    for (const file of ['apphosting.yaml', 'apphosting.staging.yaml', 'apphosting.prod.yaml', 'apphosting.production.yaml']) {
      expect(readFileSync(file, 'utf8')).not.toMatch(/DEPLOYMENT_DATA_REGION/);
    }
  });
});

describe('data region wording', () => {
  it('says no choice is offered, hints at nothing, and makes no residency claim', () => {
    const none = dataRegionNotice(null);
    expect(none.statement).toBe('Guardentra does not offer a choice of data region. There is nothing to set here.');
    expect(none.statement).not.toMatch(RESIDENCY_CLAIM);
    expect(none.earlierSetting).toBeNull();
  });

  it('adds a note only for eu: us is the default at creation and proves no selection', () => {
    for (const value of ['us', 'ap', '', {}, undefined]) {
      expect(dataRegionNotice(value).earlierSetting).toBeNull();
    }
    const eu = dataRegionNotice('eu');
    expect(eu.earlierSetting).toBe(
      'Your organization has "EU" recorded from an earlier version of this setting. That record did not move or relocate any data.',
    );
    expect(eu.earlierSetting).toMatch(/did not move or relocate any data/);
    expect(eu.earlierSetting).not.toMatch(RESIDENCY_CLAIM);
    expect(readFileSync('src/lib/orgBootstrap.ts', 'utf8')).toMatch(/dataRegion: 'us'/);
  });
});

describe('DataRegionCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('is read-only: no selector, no button, no write', async () => {
    vi.mocked(firestore.getDoc).mockResolvedValue(orgSnap({}) as never);
    render(<DataRegionCard />);
    expect(screen.getByTestId('data-region-statement')).toHaveTextContent('does not offer a choice of data region.');
    await waitFor(() => expect(firestore.getDoc).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('data-region-earlier-setting')).not.toBeInTheDocument();
    expect(firestore.updateDoc).not.toHaveBeenCalled();
    expect(readFileSync('src/components/DataRegionCard.tsx', 'utf8')).not.toMatch(/updateDoc|setDoc/);
  });

  it('shows no note for the default us value every organization is created with', async () => {
    vi.mocked(firestore.getDoc).mockResolvedValue(orgSnap({ dataRegion: 'us' }) as never);
    const { container } = render(<DataRegionCard />);
    await waitFor(() => expect(firestore.getDoc).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(screen.queryByTestId('data-region-earlier-setting')).not.toBeInTheDocument();
    expect(container.textContent).not.toMatch(/selected|preference|US\b/);
  });

  it('tells an organization with EU recorded that the record moved no data', async () => {
    vi.mocked(firestore.getDoc).mockResolvedValue(orgSnap({ dataRegion: 'eu' }) as never);
    const { container } = render(<DataRegionCard />);
    expect(await screen.findByTestId('data-region-earlier-setting')).toHaveTextContent(
      'did not move or relocate any data',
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
