import { authHeaders } from './authHeaders';

/**
 * Saves workspace settings through the server, which records the change in
 * the activity history. Only an administrator's request is accepted, and it
 * always applies to the administrator's own organization.
 */
export async function saveOrgSettings(settings: {
  profile?: { name: string; industry: string };
  frameworkPackDefaults?: Record<string, string | undefined>;
}): Promise<void> {
  const response = await fetch('/api/org/settings', {
    method: 'POST',
    headers: await authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(settings),
  });
  if (!response.ok) {
    const detail = (await response.json().catch(() => ({}))) as { error?: string };
    // The status lets a screen word the refusal itself (403: not an administrator).
    throw Object.assign(new Error(detail.error || 'The settings could not be saved.'), { status: response.status });
  }
}
