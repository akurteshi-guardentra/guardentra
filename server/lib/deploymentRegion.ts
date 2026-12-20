/**
 * The data region of THIS deployment (ADR: one deployment per region).
 *
 * A deployment serves exactly one region: its own Firebase project, database,
 * file storage and backend. The region is a fact about where the deployment was
 * provisioned, set once by the operator in `DEPLOYMENT_DATA_REGION`; it is never
 * taken from a request and never chosen per organization at run time.
 *
 * Unset means `us`, which is where every current deployment runs. A value that
 * is set but not a known region stops the server at start-up: answering "us"
 * for a mistyped "EU " would misstate where customer data lives.
 */
export type DeploymentDataRegion = 'us' | 'eu';

export const DEPLOYMENT_DATA_REGION_ENV = 'DEPLOYMENT_DATA_REGION';

export function deploymentDataRegion(
  env: NodeJS.Dict<string | undefined> = process.env,
): DeploymentDataRegion {
  const raw = env[DEPLOYMENT_DATA_REGION_ENV];
  if (raw == null || raw.trim() === '') return 'us';
  const value = raw.trim().toLowerCase();
  if (value === 'us' || value === 'eu') return value;
  throw new Error(`${DEPLOYMENT_DATA_REGION_ENV} must be "us" or "eu"`);
}

/** Call at start-up so a bad value fails the rollout, not a later request. */
export function assertDeploymentRegionConfig(
  env: NodeJS.Dict<string | undefined> = process.env,
): void {
  deploymentDataRegion(env);
}
