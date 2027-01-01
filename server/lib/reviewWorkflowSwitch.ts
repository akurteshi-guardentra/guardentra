/**
 * The switch of the workspace's own review workflow (#530), in a file of its own
 * so the decision route can ask without loading the feature.
 * Absent means off: nothing is read, stored or enforced.
 */
export function reviewWorkflowEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = String(env.REVIEW_WORKFLOW_ENABLED || '').trim().toLowerCase();
  return v === 'true' || v === '1';
}
