import { authHeaders } from './authHeaders';

/**
 * Saves workspace settings through the server, which records the change in
 * the activity history. Only an administrator's request is accepted, and it
 * always applies to the administrator's own organization.
 */
export async function saveOrgSettings(settings: {
  profile?: { name: string; industry: string };
  frameworkPackDefaults?: Record<string, string | undefined>;
  aiFileReading?: boolean;
  weeklySummaryEmail?: boolean;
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

/**
 * Whether this deployment reads uploaded files in AI reviews at all (`available`),
 * and whether an administrator of this workspace switched it on (`enabled`).
 */
export async function loadAiFileReading(): Promise<{ available: boolean; enabled: boolean }> {
  const response = await fetch('/api/org/settings/ai-file-reading', { headers: await authHeaders() });
  if (!response.ok) throw Object.assign(new Error('The setting could not be loaded.'), { status: response.status });
  const body = (await response.json().catch(() => ({}))) as { available?: unknown; enabled?: unknown };
  return { available: body.available === true, enabled: body.enabled === true };
}

/**
 * Whether this deployment sends the weekly summary email at all (`available`),
 * and whether this workspace still has it on (`enabled`; on unless an administrator turned it off).
 */
export async function loadWeeklySummary(): Promise<{ available: boolean; enabled: boolean }> {
  const response = await fetch('/api/org/settings/weekly-summary', { headers: await authHeaders() });
  if (!response.ok) throw Object.assign(new Error('The setting could not be loaded.'), { status: response.status });
  const body = (await response.json().catch(() => ({}))) as { available?: unknown; enabled?: unknown };
  return { available: body.available === true, enabled: body.enabled === true };
}
