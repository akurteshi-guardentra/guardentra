/**
 * The data region of this deployment, as built into the web app (ADR: one
 * deployment per region). Set at build time with `VITE_DATA_REGION`; unset means
 * `us`, where every current deployment runs. The server reports its own value in
 * `/api/health` (`dataRegion`), and the release checks compare the two.
 *
 * This is a fact about the deployment. It is not a per-organization setting and
 * nothing a signed-in user does can change it.
 */
import type { DataRegion } from './orgRegion';

export function parseDeploymentRegion(raw: unknown): DataRegion {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return value === 'eu' ? 'eu' : 'us';
}

export function deploymentRegion(): DataRegion {
  return parseDeploymentRegion(import.meta.env?.VITE_DATA_REGION);
}

export const REGION_NAME: Record<DataRegion, string> = {
  us: 'the United States',
  eu: 'the European Union',
};

export interface RegionStatement {
  /** Where this workspace's data is stored. */
  stored: string;
  /** Present when the organization once recorded a different preference. */
  preference: string | null;
  /** A known exception, stated rather than left out. */
  exception: string | null;
}

/**
 * What Settings may truthfully say. `orgPreference` is the value some
 * organizations recorded with the old "pin" control; it never moved any data.
 */
export function regionStatement(deployment: DataRegion, orgPreference: unknown): RegionStatement {
  const preference =
    (orgPreference === 'eu' || orgPreference === 'us') && orgPreference !== deployment
      ? `Your organization recorded a preference for hosting in ${REGION_NAME[orgPreference as DataRegion]}. ` +
        `That preference is kept, but it did not move any data: this workspace is stored in ${REGION_NAME[deployment]}. ` +
        'Nothing will be moved without telling you first and getting your agreement.'
      : null;
  return {
    stored: `This workspace's data is stored in ${REGION_NAME[deployment]}.`,
    preference,
    exception:
      deployment === 'eu'
        ? 'Exception: sign-in account details (such as name and email address) are handled by Google\u2019s sign-in service, which processes them in the United States.'
        : null,
  };
}
