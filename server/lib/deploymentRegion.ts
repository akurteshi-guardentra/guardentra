/**
 * Operator label for the region THIS deployment serves (proposed ADR: one
 * deployment per region, docs/adr/one-deployment-per-region.md).
 *
 * Under that ADR a deployment serves exactly one region with its own Firebase
 * project, database, file storage and backend. The label is set once by the
 * operator in `DEPLOYMENT_DATA_REGION`; it is never taken from a request and never
 * chosen per organization at run time.
 *
 * It is a label for release checks, not a residency statement. No deployment sets
 * it today. The repository records US compute locations for the current
 * deployments; their database and file bucket locations are not recorded here.
 * For that reason `/api/health` shows the label only when an operator has set it
 * (`deploymentRegionLabel`), and nothing is published by default.
 *
 * A value that is set but not a known region stops the server at start-up instead
 * of being silently treated as another region.
 */
export type DeploymentDataRegion = 'us' | 'eu';

export const DEPLOYMENT_DATA_REGION_ENV = 'DEPLOYMENT_DATA_REGION';

/** The label exactly as the operator set it, or null when it is not set. */
export function deploymentRegionLabel(
  env: NodeJS.Dict<string | undefined> = process.env,
): DeploymentDataRegion | null {
  const raw = env[DEPLOYMENT_DATA_REGION_ENV];
  if (raw == null || raw.trim() === '') return null;
  const value = raw.trim().toLowerCase();
  if (value === 'us' || value === 'eu') return value;
  throw new Error(`${DEPLOYMENT_DATA_REGION_ENV} must be "us" or "eu"`);
}

/** Extra `/api/health` fields: the label, only when an operator has set it. */
export function deploymentRegionHealth(
  env: NodeJS.Dict<string | undefined> = process.env,
): { deploymentRegionLabel?: DeploymentDataRegion } {
  const label = deploymentRegionLabel(env);
  return label ? { deploymentRegionLabel: label } : {};
}

/** Call at start-up so a bad value fails the rollout, not a later request. */
export function assertDeploymentRegionConfig(
  env: NodeJS.Dict<string | undefined> = process.env,
): void {
  deploymentRegionLabel(env);
}
